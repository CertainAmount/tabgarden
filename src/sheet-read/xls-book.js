// A whole .xls workbook (BIFF8) for writing it again in another format: every worksheet's cells with their style and
// formula text, the styles, the layout and the parts that cannot be carried over counted one by one. Built on this
// engine's compound file and workbook readers (cfb.js, xls.js: the container, the sheet list, the shared strings, the
// number formats, the 1904 date system and the refusals of encrypted and older files are theirs).
//
//   const book = await readBook(fileOrBytes)    // the model below, or { error, detail } as open() gives them
//   readBook(fileOrBytes, { copy: true })       // for writing a copy that has no pivot tables, connections, add-ins or
//                                               // names left out: a formula that needs one keeps its value and says so
//
// From Microsoft's [MS-XLS] v20250819: records 2.1.4 and their order in the globals and worksheet substreams 2.1.7.20
// (an embedded chart is a substream of its own, BOF to EOF, inside the worksheet's: the OBJECTS rule), Font 2.4.122, XF
// 2.4.353 with CellXF 2.5.20 and StyleXF 2.5.249, FillPattern 2.5.127, BorderStyle 2.5.15, HorizAlign 2.5.159, Palette
// 2.4.188 and Icv 2.5.161 (the fixed and default colours), Lbl 2.4.150 (with its built-in names), ExternSheet 2.4.106,
// SupBook 2.4.271, ExternName 2.4.105 with AddinUdf 2.5.1, Window1 2.4.345, Window2 2.4.346, Pane 2.4.189, Scl 2.4.247,
// ColInfo 2.4.53, Row 2.4.221, DefaultRowHeight 2.4.87, DefColWidth 2.4.89, DxGCol 2.4.98, WsBool 2.4.351, MergeCells
// 2.4.168, Formula 2.4.127, String 2.4.268 with Continue 2.4.58, ShrFmla 2.4.260, Array 2.4.4, Table 2.4.319, HLink
// 2.4.140 with the Hyperlink Object of [MS-OSHARED] 2.3.7.1 (URL and file monikers 2.3.7.6, 2.3.7.8), HLinkTooltip
// 2.4.141, Obj 2.4.181 with FtCmo 2.5.143, Note 2.4.179, CF 2.4.42, CF12 2.4.43, Dv 2.4.95, AutoFilterInfo 2.4.8,
// AutoFilter 2.4.6, SxView 2.4.313, XFExt 2.4.355, SheetExt 2.4.259, Protect 2.4.207, Password 2.4.191, ObjProtect
// 2.4.183, ScenarioProtect 2.4.245, WinProtect 2.4.347, Style 2.4.269, LeftMargin 2.4.151, RightMargin 2.4.219, TopMargin 2.4.328,
// BottomMargin 2.4.27, Setup 2.4.257, Header 2.4.136, Footer 2.4.124, HCenter 2.4.135, VCenter 2.4.342, PrintGrid
// 2.4.202, PrintRowCol 2.4.203, HorizontalPageBreaks 2.4.142, VerticalPageBreaks 2.4.343. Record 0x00D6 (a text cell
// with formatting runs, written by some older programs) is not in [MS-XLS]; it is read with the layout of Label 2.4.148
// and counted as rich text. Also Country 2.4.63, FileSharing 2.4.118, NameCmt 2.4.176, HeaderFooter 2.4.137, PLV 2.4.200,
// FeatHdr 2.4.112 with EnhancedProtection 2.5.104, Feat 2.4.111, ExtRst 2.5.109, CalcMode, CalcCount, CalcDelta, CalcIter,
// CalcPrecision, CalcRefMode and CalcSaveRecalc 2.4.31 to 2.4.37. Every other record kind: xls-parts.js, so no kind goes by unsaid.
import { ReadError, byteSource } from './zip.js';
import { openCfb } from './cfb.js';
import { openXls, charsAt } from './xls.js';
import { open as openAny } from './index.js';
import { LIMITS as XLSX_LIMITS } from './xlsx.js';
import { toText, builtinName, colName, sheetRef, newerFunction, ERRORS, u16, u32, f64 } from './xls-formula.js';
import { LEFT, NONE, streamsLeft, docProps } from './xls-parts.js';

export { colName, sheetRef } from './xls-formula.js';

// Totals over the whole workbook, checked while it is read, before anything is written (a file of a few megabytes can
// otherwise ask for far more memory: one shared string under millions of cells, long text results, a formula whose
// text grows with every token, millions of merged ranges or links). Each is held until the copy is written.
//   cells        cells with a value or a style
//   rows         rows with a height, a style or a cell
//   parts        merged ranges, hyperlinks and their tooltips, column ranges, page breaks, shared and array formulas
//   textChars    characters of text cells and formula results kept outside the shared string table
//   formulaChars characters of one formula's text (longer ones are kept as their value)
//   formulaTotal characters of all formula texts kept
//   memory       the bytes all of these are expected to take while the copy is written, added up with the weights
//                below; it stops a file that holds a little of everything before the reader gets anywhere near the
//                end of the memory a tab has
// A reader that reaches one stops with { error: 'too-big', detail: 'limit:<name>:<value>' }.
//   records      records walked in all the sheets (a sheet listed many times, or millions of records of no use, cost
//                time even when they hold nothing)
// (The globals are capped by src/xls.js: 500,000 records, 65,536 cell formats, fonts, number formats and names each.)
export const BOOK_LIMITS = { cells: 3000000, rows: 1000000, parts: 1000000, textChars: 64000000, formulaChars: 8192, formulaTotal: 32000000, records: 8000000, memory: 700000000 };
// Bytes each item takes until the copy is written, from the peak resident size of Node reading and writing files of
// one kind each (site research/xls-to-xlsx/amplify.txt, 2026-12-03): 3,000,000 numbers 471 MB, 1,000,000 merged
// ranges 268 MB, 300,000 hyperlinks 536 MB, 400,000 cells of one shared formula 314 MB, 650 texts of 30,000 characters
// 205 MB (each with the process's own base of about 50 MB).
export const WEIGHTS = { cells: 160, rows: 100, parts: 250, links: 1600, formulaCells: 650, textChars: 8, styles: 400, names: 600, records: 0 };

const R = {
  BOF: 0x0809, EOF: 0x000a, CONTINUE: 0x003c, FONT: 0x0031, XF: 0x00e0, PALETTE: 0x0092, EXTERNSHEET: 0x0017, SUPBOOK: 0x01ae, EXTERNNAME: 0x0023,
  LBL: 0x0018, WINDOW1: 0x003d, PROTECT: 0x0012, PASSWORD: 0x0013, WINPROTECT: 0x0019, XFEXT: 0x087d, SST: 0x00fc, STYLE: 0x0293,
  LABELSST: 0x00fd, LABEL: 0x0204, RSTRING: 0x00d6, NUMBER: 0x0203, RK: 0x027e, MULRK: 0x00bd, BOOLERR: 0x0205, FORMULA: 0x0006, STRING: 0x0207,
  BLANK: 0x0201, MULBLANK: 0x00be, SHRFMLA: 0x04bc, ARRAY: 0x0221, TABLE: 0x0236, MERGECELLS: 0x00e5, ROW: 0x0208, COLINFO: 0x007d,
  DEFAULTROWHEIGHT: 0x0225, DEFCOLWIDTH: 0x0055, STANDARDWIDTH: 0x0099, WSBOOL: 0x0081, WINDOW2: 0x023e, PANE: 0x0041, SCL: 0x00a0,
  HLINK: 0x01b8, HLINKTOOLTIP: 0x0800, OBJ: 0x005d, NOTE: 0x001c, CF: 0x01b1, CF12: 0x087a, DV: 0x01be, AUTOFILTERINFO: 0x009d,
  AUTOFILTER: 0x009e, SXVIEW: 0x00b0, SHEETEXT: 0x0862, OBJPROTECT: 0x0063, SCENPROTECT: 0x00dd,
  LEFTMARGIN: 0x0026, RIGHTMARGIN: 0x0027, TOPMARGIN: 0x0028, BOTTOMMARGIN: 0x0029, SETUP: 0x00a1, HEADER: 0x0014, FOOTER: 0x0015,
  HCENTER: 0x0083, VCENTER: 0x0084, PRINTGRID: 0x002b, PRINTROWCOL: 0x002a, HPAGEBREAKS: 0x001b, VPAGEBREAKS: 0x001a,
  COUNTRY: 0x008c, FILESHARING: 0x005b, NAMECMT: 0x0894, PROT4REV: 0x01af, HEADERFOOTER: 0x089c, PLV: 0x088b, FEATHDR: 0x0867, FEAT: 0x0868,
  VIEWBEGIN: 0x01aa, VIEWEND: 0x01ab, AUTOFILTER12: 0x087e,
  CALCCOUNT: 0x000c, CALCMODE: 0x000d, CALCPRECISION: 0x000e, CALCREFMODE: 0x000f, CALCDELTA: 0x0010, CALCITER: 0x0011, CALCSAVE: 0x005f,
};
// records read elsewhere: BoundSheet8, Date1904 and Format by xls.js, FilePass refused by it; Continue with the record before it
const ELSEWHERE = new Set([0x0085, 0x0022, 0x041e, 0x002f]);
// The least bytes of the records that hold a cell, a range or a setting: a shorter one cannot be read, and is counted.
const LEAST = {
  [R.LABELSST]: 10, [R.LABEL]: 9, [R.RSTRING]: 9, [R.NUMBER]: 14, [R.RK]: 10, [R.MULRK]: 6, [R.BOOLERR]: 8, [R.FORMULA]: 22, 0x0406: 22, 0x0206: 22, [R.SHRFMLA]: 8, [R.ARRAY]: 8, [R.TABLE]: 8,
  [R.MERGECELLS]: 2, [R.ROW]: 16, [R.COLINFO]: 10, [R.AUTOFILTERINFO]: 2, [R.WINDOW2]: 6, [R.OBJ]: 6, [R.FONT]: 15, [R.XF]: 20, [R.LBL]: 14, [R.SUPBOOK]: 4,
};
// A record no case above took: counted by its name (xls-parts.js LEFT), known to hold nothing the copy is missing (NONE),
// or counted by its number.
function other(book, type) {
  if (LEFT[type]) count(book.counts.parts, LEFT[type]);
  else if (!NONE.has(type) && !ELSEWHERE.has(type)) count(book.counts.unknown, type);
}

// Icv 2.5.161: 0-7 fixed, 8-63 the default palette (replaced by a Palette record when there is one)
const DEFAULT_PALETTE = [
  0x000000, 0xffffff, 0xff0000, 0x00ff00, 0x0000ff, 0xffff00, 0xff00ff, 0x00ffff, 0x800000, 0x008000, 0x000080, 0x808000, 0x800080, 0x008080, 0xc0c0c0, 0x808080,
  0x9999ff, 0x993366, 0xffffcc, 0xccffff, 0x660066, 0xff8080, 0x0066cc, 0xccccff, 0x000080, 0xff00ff, 0xffff00, 0x00ffff, 0x800080, 0x800000, 0x008080, 0x0000ff,
  0x00ccff, 0xccffff, 0xccffcc, 0xffff99, 0x99ccff, 0xff99cc, 0xcc99ff, 0xffcc99, 0x3366ff, 0x33cccc, 0x99cc00, 0xffcc00, 0xff9900, 0xff6600, 0x666699, 0x969696,
  0x003366, 0x339966, 0x003300, 0x333300, 0x993300, 0x993366, 0x333399, 0x333333,
];
const FIXED = [0x000000, 0xffffff, 0xff0000, 0x00ff00, 0x0000ff, 0xffff00, 0xff00ff, 0x00ffff];

// Records from `pos` to the EOF of the substream that starts there. An embedded chart is a substream inside a
// worksheet's: its BOF and EOF are counted so the worksheet's own EOF ends the walk.
function walk(w, pos, each) {
  let depth = 0;
  while (pos + 4 <= w.length) {
    const type = u16(w, pos), size = u16(w, pos + 2);
    if (pos + 4 + size > w.length) throw new ReadError('damaged', 'record runs past the end of the workbook stream');
    const data = w.subarray(pos + 4, pos + 4 + size);
    if (type === R.BOF) depth++;
    each(type, data, depth, pos);
    pos += 4 + size;
    if (type === R.EOF && --depth <= 0) return;
  }
}

// XLUnicodeString (cch u16) or ShortXLUnicodeString (cch u8) at o: { s, end }
function xlString(b, o, short) {
  if (o + (short ? 1 : 2) >= b.length) return { s: '', end: b.length };
  const cch = short ? b[o] : u16(b, o);
  const p = o + (short ? 1 : 2), high = b[p] & 1;
  const q = p + 1;
  const n = Math.min(cch, Math.floor((b.length - q) / (high ? 2 : 1)));
  return { s: charsAt(b, q, n, high), end: q + n * (high ? 2 : 1) };
}

// The pieces of a record and the Continue records after it (record at `pos`, data `d`)
function pieces(w, pos, d) {
  const list = [d];
  for (let q = pos + 4 + d.length; q + 4 <= w.length && u16(w, q) === R.CONTINUE; q += 4 + u16(w, q + 2)) list.push(w.subarray(q + 4, q + 4 + u16(w, q + 2)));
  return list;
}
// XLUnicodeString across pieces: each Continue piece inside the characters starts with its own fHighByte (2.4.58).
// { s, cut }: cut when the pieces end before the characters do.
function stringAcross(list) {
  let i = 0, o = 0;
  const left = () => (list[i] ? list[i].length - o : 0);
  const byte = () => { while (left() < 1) { i++; o = 0; if (!list[i]) throw new Error('cut'); } return list[i][o++]; };
  const parts = [];
  const s = () => parts.join('');
  try {
    let cch = byte() | (byte() << 8), high = byte() & 1;
    while (cch > 0) {
      if (left() === 0) { i++; o = 0; if (!list[i]) return { s: s(), cut: true }; high = list[i][o++] & 1; continue; }
      const k = Math.min(cch, high ? left() >> 1 : left());
      if (!k) return { s: s(), cut: true };
      parts.push(charsAt(list[i], o, k, high)); o += high ? 2 * k : k; cch -= k;
    }
  } catch { return { s: s(), cut: true }; }
  return { s: s(), cut: false };
}

function rk(x) {
  let v;
  if (x & 2) v = (x | 0) >> 2;
  else { const dv = new DataView(new ArrayBuffer(8)); dv.setUint32(4, (x & 0xfffffffc) >>> 0, true); v = dv.getFloat64(0, true); }
  return x & 1 ? v / 100 : v;
}

// Which shared strings have formatting runs (rich text) and which have furigana (a phonetic string, ExtRst): the SST
// walked again only for these. [rich, phonetic]
function richStrings(w, sstPos) {
  const rich = new Set(), phonetic = new Set();
  if (sstPos < 0) return [rich, phonetic];
  const list = [];
  let pos = sstPos;
  for (;;) {
    const size = u16(w, pos + 2);
    list.push(w.subarray(pos + 4, pos + 4 + size));
    pos += 4 + size;
    if (pos + 4 > w.length || u16(w, pos) !== R.CONTINUE) break;
  }
  let i = 0, o = 8;
  const left = () => (list[i] ? list[i].length - o : 0);
  const next = () => { i++; o = 0; if (!list[i]) throw new Error('end'); };
  const byte = () => { while (left() < 1) next(); return list[i][o++]; };
  const skip = (n) => { while (n > 0) { if (left() === 0) next(); const k = Math.min(n, left()); o += k; n -= k; } };
  const n = u32(list[0], 4);
  try {
    for (let k = 0; k < n; k++) {
      let cch = byte() | (byte() << 8);
      const fl = byte();
      let high = fl & 1;
      const runs = fl & 8 ? byte() | (byte() << 8) : 0;
      const ext = fl & 4 ? (byte() | (byte() << 8)) + (byte() | (byte() << 8)) * 0x10000 : 0;
      while (cch > 0) {
        if (left() === 0) { next(); high = list[i][o++] & 1; continue; }
        const can = high ? left() >> 1 : left();
        if (can === 0) throw new Error('split');
        const k2 = Math.min(cch, can);
        o += k2 * (high ? 2 : 1); cch -= k2;
      }
      skip(runs * 4);
      if (runs) rich.add(k);
      if (ext >= 12) { skip(10); if (byte() | byte()) phonetic.add(k); skip(ext - 12); } else skip(ext); // (its characters' count is at byte 10)
    }
  } catch { /* the reader of xls.js has said what it could read */ }
  return [rich, phonetic];
}

function readGlobals(doc, book) {
  const w = doc.w;
  const fonts = [], xfs = [], supbooks = [], xti = [];
  let palette = null, ext = [], sstPos = -1, lastSup = null, nameIndex = 0;
  const lbls = [];
  walk(w, 0, (type, d, depth, pos) => {
    if (depth !== 1) return;
    if (d.length < LEAST[type]) book.counts.damaged++;
    switch (type) {
      case R.FONT: {
        if (d.length < 15) { fonts.push(null); break; }
        const fl = u16(d, 2);
        fonts.push({ sz: u16(d, 0) / 20, i: !!(fl & 2), strike: !!(fl & 8), outline: !!(fl & 16), shadow: !!(fl & 32), icv: u16(d, 4), b: u16(d, 6) >= 700, va: u16(d, 8), u: d[10], family: d[11], charset: d[12], name: xlString(d, 14, true).s });
        break;
      }
      case R.XF: {
        if (d.length < 20) { xfs.push(null); break; }
        const fl = u16(d, 4), al = d[6], ind = d[8], b1 = u32(d, 10), b2 = u32(d, 14), fill = u16(d, 18);
        xfs.push({
          font: u16(d, 0), fmt: u16(d, 2), locked: !!(fl & 1), hidden: !!(fl & 2), style: !!(fl & 4),
          h: al & 7, wrap: !!(al & 8), v: (al >> 4) & 7, rot: d[7], indent: ind & 15, shrink: !!(ind & 16), order: (ind >> 6) & 3,
          bl: b1 & 15, br: (b1 >> 4) & 15, bt: (b1 >> 8) & 15, bb: (b1 >> 12) & 15, cl: (b1 >> 16) & 0x7f, cr: (b1 >> 23) & 0x7f, diag: (b1 >>> 30) & 3,
          ct: b2 & 0x7f, cb: (b2 >> 7) & 0x7f, cd: (b2 >> 14) & 0x7f, bd: (b2 >> 21) & 15, fls: (b2 >>> 26) & 0x3f,
          fg: fill & 0x7f, bg: (fill >> 7) & 0x7f,
        });
        break;
      }
      case R.PALETTE: {
        const n = d.length >= 2 ? u16(d, 0) : 0;
        palette = DEFAULT_PALETTE.slice();
        for (let k = 0; k < n && k < 56 && 2 + 4 * k + 3 <= d.length; k++) palette[k] = (d[2 + 4 * k] << 16) | (d[3 + 4 * k] << 8) | d[4 + 4 * k];
        break;
      }
      case R.SUPBOOK: {
        const kind = d.length >= 4 ? u16(d, 2) : 0;
        // a link to a workbook, or by its path: one space, a link no longer used; U+0000 alone, the same sheet; an
        // application, U+0003 and a topic, data another program gives (DDE or OLE)
        const path = kind > 0 && kind <= 0xff && d.length > 5 ? charsAt(d, 5, Math.min(kind, Math.floor((d.length - 5) / (d[4] & 1 ? 2 : 1))), d[4] & 1) : '';
        lastSup = { kind: kind === 0x0401 ? 'self' : kind === 0x3a01 ? 'addin' : path === ' ' || path === '\u0000' ? 'unused' : path.charCodeAt(0) !== 1 && path.includes('\u0003') ? 'dde' : 'external', names: [] };
        supbooks.push(lastSup);
        break;
      }
      case R.EXTERNNAME: if (lastSup) lastSup.names.push(d.length > 7 ? xlString(d, 6, true).s : ''); break;
      case R.EXTERNSHEET: {
        // the XTI list can go on in Continue records
        let all = d, q = pos + 4 + d.length;
        while (q + 4 <= w.length && u16(w, q) === R.CONTINUE) { const s = u16(w, q + 2); const m = new Uint8Array(all.length + s); m.set(all); m.set(w.subarray(q + 4, q + 4 + s), all.length); all = m; q += 4 + s; }
        const n = all.length >= 2 ? u16(all, 0) : 0;
        for (let k = 0; k < n && 2 + 6 * k + 6 <= all.length; k++) xti.push({ sup: u16(all, 2 + 6 * k), first: (u16(all, 4 + 6 * k) << 16) >> 16, last: (u16(all, 6 + 6 * k) << 16) >> 16 });
        break;
      }
      case R.LBL: {
        nameIndex++;
        if (d.length < 14) { lbls.push(null); break; }
        const fl = u16(d, 0), cch = d[3], cce = u16(d, 4), itab = u16(d, 8);
        const high = d[14] & 1;
        let s = '';
        const q = 15;
        for (let j = 0; j < cch && q + j * (high ? 2 : 1) + (high ? 1 : 0) < d.length; j++) s += String.fromCharCode(high ? u16(d, q + 2 * j) : d[q + j]);
        const start = q + cch * (high ? 2 : 1);
        const builtin = !!(fl & 0x20);
        lbls.push({ newer: builtin ? null : newerFunction(s), name: builtin ? null : s, builtin: builtin ? s.charCodeAt(0) : null, hidden: !!(fl & 1), macro: !!(fl & 0x0e), itab, rgce: d.subarray(start, start + cce), rgcb: d.subarray(Math.min(start + cce, d.length)) });
        break;
      }
      case R.WINDOW1: if (d.length >= 12) book.activeTab = u16(d, 10); break;
      case R.PROTECT: if (d.length >= 2 && u16(d, 0)) book.protect.structure = true; break;
      case R.WINPROTECT: if (d.length >= 2 && u16(d, 0)) book.protect.windows = true; break;
      case R.PASSWORD: if (d.length >= 2 && u16(d, 0)) book.protect.password = u16(d, 0); break;
      case R.XFEXT: ext.push(1); break;
      case R.STYLE: if (d.length >= 2 && !(u16(d, 0) & 0x8000)) book.counts.namedStyles++; break; // Style 2.4.269: a style the user named (not a built-in one)
      case R.SST: sstPos = pos; break;
      case R.COUNTRY: if (d.length >= 4) book.countries = [u16(d, 0), u16(d, 2)]; break;
      case R.FILESHARING: if (d.length >= 4) book.sharing = { readOnly: u16(d, 0) === 1, password: u16(d, 2), user: u16(d, 2) && d.length > 6 ? xlString(d, 4, false).s : '' }; break;
      case R.NAMECMT: { // the comment of the name before it
        const l = lbls[lbls.length - 1];
        if (!l || d.length < 17) { book.counts.damaged++; break; }
        const n = u16(d, 12), high = d[16] & 1, q = 17 + n * (high ? 2 : 1), m = u16(d, 14);
        if (q < d.length) l.comment = charsAt(d, q + 1, Math.min(m, Math.floor((d.length - q - 1) / (d[q] & 1 ? 2 : 1))), d[q] & 1);
        break;
      }
      case R.PROT4REV: if (d.length >= 2 && u16(d, 0)) book.counts.parts.set('sharing', 1); break;
      case 0x0051: case 0x0052: case 0x01b5: break; // here the source range of a pivot table, which is counted as one
      case R.CALCPRECISION: if (d.length >= 2) book.calc.full = u16(d, 0) !== 0; break;
      case R.FEATHDR: case R.OBJPROTECT: case R.SCENPROTECT: break; // (a sheet's settings: outside a sheet they are of none)
      default: other(book, type);
    }
  });
  book.fonts = fonts;
  book.xfs = xfs;
  book.palette = palette || DEFAULT_PALETTE;
  book.counts.xfExt = ext.length;
  [book.rich, book.phonetic] = richStrings(w, sstPos);
  book.sup = supbooks;
  book.xti = xti;
  book.lbls = lbls;
}

// a color index as 'RRGGBB', or null for the automatic colors
export function rgbOf(book, icv) {
  if (icv < 8) return hex(FIXED[icv]);
  if (icv < 64) return hex(book.palette[icv - 8]);
  return null;
}
const hex = (n) => n.toString(16).padStart(6, '0').toUpperCase();

// Sheet names as an .xlsx can hold them: none of \ / ? * [ ] :, not starting or ending with ', at most 31 characters,
// not "History", none empty, none the same as another ignoring case.
function outNames(list) {
  const used = new Set(), out = [];
  for (const [k, n0] of list.entries()) {
    let n = n0.replace(/[\\/?*[\]:\u0000-\u001f]/g, '_').replace(/^'+|'+$/g, (m) => '_'.repeat(m.length));
    if (/^history$/i.test(n)) n += '_';
    n = [...n].slice(0, 31).join('');
    if (!n) n = `Sheet${k + 1}`;
    let m = n, i = 2;
    while (used.has(m.toLowerCase())) { const suf = ` (${i++})`; m = [...n].slice(0, 31 - suf.length).join('') + suf; }
    used.add(m.toLowerCase());
    out.push(m);
  }
  return out;
}

const count = (map, k, n = 1) => map.set(k, (map.get(k) || 0) + n);

export async function readBook(input, options = {}) {
  const limits = { ...XLSX_LIMITS, ...(options.limits || {}) };
  const blimits = { ...BOOK_LIMITS, ...(options.bookLimits || {}) };
  try {
    const src = byteSource(input);
    if (src.size === 0) return { error: 'empty', detail: 'the file is empty' };
    const head = await src.read(0, Math.min(src.size, 8));
    const cfbSig = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
    if (!cfbSig.every((v, i) => head[i] === v)) {
      const d = await openAny(input, { limits });
      if (d.error) return { error: d.error, detail: d.detail };
      return { error: 'not-xls', detail: d.format };
    }
    const cfb = await openCfb(src, limits);
    const names = new Set(cfb.streams.keys());
    if (names.has('encryptioninfo') && names.has('encryptedpackage')) throw new ReadError('encrypted', 'the file is protected with a password');
    if ([...names].some((n) => n.startsWith('\u0006dataspaces/'))) throw new ReadError('encrypted', 'the file is protected (rights management)');
    if (!names.has('workbook') && !names.has('book')) throw new ReadError('not-a-spreadsheet', 'a compound file of another kind (for example a Word or Outlook file)');
    const doc = await openXls(src, cfb, limits);
    const noted = (code) => (doc.notes.find((n) => n.code === code) || {}).detail || 0;
    // what the reader counts: formulas and the ones kept as formulas, and every part not carried or changed
    // (src/xls-xlsx-write.js prepare() sets linksUnsafe and shownFirst)
    const counts = {
      formulas: 0, kept: 0, formulaValues: new Map(), macros: doc.notes.some((n) => n.code === 'macros') ? 1 : 0, externalLinks: noted('external-links'), dataConnections: noted('data-connections'),
      sheetsLeft: new Map(), sheetsLeftNames: [], renamed: [], namesLeft: new Map(), linksLeft: 0, linksUnsafe: 0, objects: new Map(), comments: 0, condFormats: 0, validations: 0, filters: 0, pivots: 0, rich: 0, splits: 0,
      textCut: noted('text-cut'), stringsCut: noted('strings-cut'), badStrings: 0, textDamaged: 0, xfExt: 0, shownFirst: 0, linksFile: 0, namedStyles: 0,
      // parts by name (xls-parts.js), record kinds this reader does not know (number -> how many), records too short to
      // read, cells with furigana, links to another program, texts of the document properties not read; and, set by
      // prepare(), cells whose number format the file does not define
      parts: streamsLeft(names), unknown: new Map(), damaged: 0, phonetic: 0, ddeLinks: 0, propsUnread: 0, localDates: 0, formatsUnknown: 0, notNumbers: 0,
    };
    const book = { format: 'xls', date1904: doc.date1904, fmts: doc.fmts, activeTab: 0, protect: {}, sheets: [], names: [], counts, sst: doc.sst, countries: [], sharing: null, calc: {}, props: {} };
    const stream = (n) => { const e = cfb.streams.get(n); return e && e.size && e.size <= 4194304 ? cfb.open(n) : null; };
    try {
      const p = docProps(stream('\u0005summaryinformation'), stream('\u0005documentsummaryinformation'));
      book.props = p.props; counts.propsUnread = p.unread;
      if (p.custom) counts.parts.set('customProperty', p.custom);
    } catch (err) { if (!(err instanceof ReadError)) throw err; counts.propsUnread = 1; }
    readGlobals(doc, book);
    counts.externalLinks = book.sup.filter((s) => s.kind === 'external').length;
    counts.ddeLinks = book.sup.filter((s) => s.kind === 'dde').length;
    // the totals, and the progress: { phase: 'read', sheet, sheets, cells } about every 65,536 records
    const used = { cells: 0, rows: 0, parts: 0, textChars: 0, links: 0, formulaCells: 0, styles: 0, names: 0, records: 0, memory: 0 };
    const budget = (name, n = 1) => {
      if ((used[name] += n) > (blimits[name] ?? Infinity)) throw new ReadError('too-big', `limit:${name}:${blimits[name]}`);
      if ((used.memory += WEIGHTS[name] * n) > blimits.memory) throw new ReadError('too-big', `limit:memory:${blimits.memory}`);
    };
    budget('styles', book.xfs.length + book.fonts.length + Object.keys(doc.fmts).length);
    budget('names', book.lbls.length);
    // the worksheets kept, in order; the others counted by kind
    const kept = [];
    doc.sheets.forEach((s, i) => { if (s.kind === 'worksheet') kept.push(i); else { count(book.counts.sheetsLeft, s.kind); counts.sheetsLeftNames.push({ kind: s.kind, name: s.name }); } });
    if (!kept.length) throw new ReadError('no-worksheets', 'the workbook has no worksheets');
    const outName = outNames(kept.map((i) => doc.sheets[i].name));
    const outOf = new Map(kept.map((i, k) => [i, k]));
    kept.forEach((i, k) => { if (outName[k] !== doc.sheets[i].name) book.counts.renamed.push({ from: doc.sheets[i].name, to: outName[k] }); });
    book.activeTab = outOf.has(book.activeTab) ? outOf.get(book.activeTab) : 0;

    // formula context shared by every formula of the book
    const sheetOut = (itab) => (outOf.has(itab) ? outName[outOf.get(itab)] : null);
    const ref3d = (ixti) => {
      const t = book.xti[ixti];
      if (!t) return { why: 'damaged' };
      const sb = book.sup[t.sup];
      if (!sb) return { why: 'damaged' };
      if (sb.kind !== 'self') return { why: sb.kind === 'dde' ? 'dde' : 'external' };
      if (t.first < 0 || t.last < 0) return { deleted: true };
      const a = sheetOut(t.first), z = sheetOut(t.last);
      if (a === null || z === null) return { why: 'sheet-left-out' };
      return { first: a, last: z };
    };
    let nameUse = null; // while the names themselves are read: the names each one uses
    const nameText = (index, curSheet) => {
      const l = book.lbls[index - 1];
      if (!l) return { why: 'damaged' };
      // the name of a function newer than the format, whatever its flags say (Excel marks it as a hidden macro function)
      if (l.newer) return l.newer.fn ? { text: l.newer.fn, fn: true } : { why: l.newer.why };
      if (l.macro) return { why: 'macro-function' };
      if (options.copy && nameUse) nameUse.push(index - 1);
      if (options.copy && l.left) return { why: 'name-left-out' };
      const nm = l.builtin !== null ? `_xlnm.${builtinName(l.builtin) || 'Unknown'}` : l.name;
      if (l.builtin !== null && !builtinName(l.builtin)) return { why: 'damaged' };
      // (curSheet counts the sheets kept, itab all of them)
      if (l.itab && outOf.get(l.itab - 1) !== curSheet) { const s = sheetOut(l.itab - 1); if (s === null) return { why: 'sheet-left-out' }; return { text: `${sheetRef(s)}!${nm}` }; }
      return { text: nm };
    };
    const ctxFor = (curSheet, row, col, shared) => ({
      row, col, shared, copy: !!options.copy,
      ref3d,
      name: (i) => nameText(i, curSheet),
      nameX: (ixti, i) => {
        const t = book.xti[ixti];
        const sb = t && book.sup[t.sup];
        if (!sb) return { why: 'damaged' };
        if (sb.kind === 'self') return nameText(i, curSheet);
        if (sb.kind === 'addin') { const n = sb.names[i - 1]; if (!n) return { why: 'damaged' }; const f = newerFunction(n); if (f) return f.fn ? { text: f.fn, fn: true } : { why: f.why }; return /^[A-Za-z_][A-Za-z0-9_.]*$/.test(n) ? { text: n, addin: true } : { why: 'function' }; }
        return { why: sb.kind === 'dde' ? 'dde' : 'external' };
      },
    });
    let formulaTotal = 0;
    book.formula = (rgce, rgcb, curSheet, row, col, shared) => {
      const r = toText(rgce, rgcb, { ...ctxFor(curSheet, row, col, shared), max: blimits.formulaChars });
      if (r.text !== undefined && (formulaTotal += r.text.length) > blimits.formulaTotal) throw new ReadError('too-big', `limit:formulaTotal:${blimits.formulaTotal}`);
      return r;
    };

    // defined names; the names of newer functions are the program's marks, not names of the workbook. A name whose
    // definition uses a name that is left out is left out too (in a copy it would be #NAME?).
    const left = (i, why) => { book.lbls[i].left = why; count(counts.namesLeft, why); };
    const usedBy = new Map(), queue = [];
    book.lbls.forEach((l, i) => {
      if (!l) { count(counts.namesLeft, 'damaged'); return; }
      if (l.newer) return;
      const text = nameOf(l);
      if (text.why) { left(i, text.why); queue.push(i); return; }
      for (const u of text.uses) { const m = usedBy.get(u); if (m) m.push(i); else usedBy.set(u, [i]); }
      l.out = { name: l.builtin !== null ? `_xlnm.${builtinName(l.builtin)}` : l.name, local: l.itab ? outOf.get(l.itab - 1) : null, hidden: l.hidden, text: text.text, ...(l.comment ? { comment: l.comment } : {}) };
    });
    function nameOf(l) {
      if (l.macro || (l.builtin !== null && [1, 2, 8, 9, 10, 11].includes(l.builtin))) return { why: 'macro-function' };
      if (l.builtin !== null && !builtinName(l.builtin)) return { why: 'damaged' };
      if (l.itab && !outOf.has(l.itab - 1)) return { why: 'sheet-left-out' };
      if (!l.rgce.length) return { why: 'damaged' };
      nameUse = [];
      const r = toText(l.rgce, l.rgcb, { ...ctxFor(l.itab ? outOf.get(l.itab - 1) : null, 0, 0, true), max: blimits.formulaChars });
      const uses = nameUse; nameUse = null;
      if (r.why) return r;
      if ((formulaTotal += r.text.length) > blimits.formulaTotal) throw new ReadError('too-big', `limit:formulaTotal:${blimits.formulaTotal}`);
      return { uses, text: r.text.replace(/^\((.*)\)$/s, (m, inner) => (/[(),]/.test(inner) ? m : inner)) };
    }
    if (options.copy) for (let i; (i = queue.pop()) !== undefined;) for (const k of usedBy.get(i) || []) if (!book.lbls[k].left) { left(k, 'name-left-out'); queue.push(k); }
    book.names = book.lbls.filter((l) => l && l.out && !l.left).map((l) => l.out);

    for (const [k, i] of kept.entries()) {
      const tell = options.onProgress ? () => options.onProgress({ phase: 'read', sheet: k + 1, sheets: kept.length, cells: used.cells }) : null;
      if (tell) tell();
      const sh = readSheet(doc, book, doc.sheets[i], k, outName[k], budget, tell);
      book.sheets.push(sh);
      if (options.onSheet) await options.onSheet(k, kept.length);
    }
    for (const s of book.sheets) { counts.formulas += s.formulas; counts.kept += s.kept; }
    return book;
  } catch (err) {
    if (err instanceof ReadError) return { error: err.code, detail: err.why };
    return { error: 'failed', detail: String(err && err.message || err) };
  }
}

function readSheet(doc, book, sh, index, name, budget, tell) {
  const w = doc.w;
  const out = {
    name, origName: sh.name, state: sh.state, rows: new Map(), cols: [], merges: [], links: [], view: {}, pane: null, protect: null,
    margins: {}, setup: null, header: '', footer: '', print: {}, rowBreaks: [], colBreaks: [], tabColor: null, format: {}, outline: {}, fitToPage: false,
    formulas: 0, values: new Map(), objects: new Map(), comments: 0, condFormats: 0, validations: 0, filters: 0, pivots: 0, rich: 0, phonetic: 0, linksLeft: 0, splits: 0, chartsInSheet: 0, hf: null, protectFlags: null,
  };
  const row = (r) => { let x = out.rows.get(r); if (!x) { budget('rows'); x = { cells: [] }; out.rows.set(r, x); } return x; };
  const put = (r, c, cell) => {
    if (r > 65535 || c > 255) return;
    const x = row(r);
    if (x.cells[c] === undefined) budget('cells');
    x.cells[c] = cell;
  };
  const text = (s) => { budget('textChars', s.length); return s; };
  let recs = 0;
  const shared = new Map(); // "r,c" of the first cell -> { kind: 'shared' | 'array' | 'table', range, rgce, rgcb }
  const pendingExp = []; // formula cells whose tokens are in a ShrFmla, Array or Table record
  let pending = null, autoFilterButtons = 0, dropdowns = 0, tooltips = [];
  let lastFormula = null;
  // a custom view (UserSViewBegin to UserSViewEnd) holds margins, headers and page breaks of its own: not the sheet's
  let inView = false;
  walk(w, sh.pos, (type, d, depth, pos) => {
    budget('records');
    if (tell && (++recs & 0xffff) === 0) tell();
    if (depth !== 1) return; // inside an embedded chart
    if (type === R.VIEWBEGIN) inView = true; else if (type === R.VIEWEND) inView = false;
    if (inView) return;
    if (d.length < LEAST[type]) book.counts.damaged++;
    switch (type) {
      case R.LABELSST: if (d.length >= 10) { const i = u32(d, 6); let s = book.sst[i]; if (s === undefined) { s = ''; book.counts.badStrings++; } if (book.rich.has(i)) out.rich++; if (book.phonetic.has(i)) out.phonetic++; put(u16(d, 0), u16(d, 2), { t: 's', v: s, s: u16(d, 4) }); } break;
      case R.LABEL: case R.RSTRING: if (d.length >= 9) { const t = stringAcross([d.subarray(6)]); if (t.cut) book.counts.textDamaged++; put(u16(d, 0), u16(d, 2), { t: 's', v: text(t.s.slice(0, 32767)), s: u16(d, 4) }); if (type === R.RSTRING) out.rich++; } break;
      case R.NUMBER: if (d.length >= 14) put(u16(d, 0), u16(d, 2), { t: 'n', v: f64(d, 6), s: u16(d, 4) }); break;
      case R.RK: if (d.length >= 10) put(u16(d, 0), u16(d, 2), { t: 'n', v: rk(u32(d, 6)), s: u16(d, 4) }); break;
      case R.MULRK: {
        if (d.length < 6) break;
        const r = u16(d, 0), c0 = u16(d, 2), n = Math.floor((d.length - 6) / 6);
        for (let j = 0; j < n; j++) { const o = 4 + 6 * j; put(r, c0 + j, { t: 'n', v: rk(u32(d, o + 2)), s: u16(d, o) }); }
        break;
      }
      case R.BOOLERR: if (d.length >= 8) put(u16(d, 0), u16(d, 2), d[7] ? { t: 'e', v: ERRORS[d[6]] || '#N/A', s: u16(d, 4) } : { t: 'b', v: d[6] === 1, s: u16(d, 4) }); break;
      case R.BLANK: if (d.length >= 6) put(u16(d, 0), u16(d, 2), { t: 'z', s: u16(d, 4) }); break;
      case R.MULBLANK: {
        if (d.length < 6) break;
        const r = u16(d, 0), c0 = u16(d, 2), n = Math.floor((d.length - 6) / 2);
        for (let j = 0; j < n; j++) put(r, c0 + j, { t: 'z', s: u16(d, 4 + 2 * j) });
        break;
      }
      case R.FORMULA: case 0x0406: case 0x0206: { // (some programs write the number older versions used, with the same contents)
        if (d.length < 22) break;
        const r = u16(d, 0), c = u16(d, 2), x = u16(d, 4);
        let cell;
        if (u16(d, 12) === 0xffff) {
          const kind = d[6];
          if (kind === 0) cell = { t: 's', v: '', s: x };
          else if (kind === 1) cell = { t: 'b', v: d[8] === 1, s: x };
          else if (kind === 2) cell = { t: 'e', v: ERRORS[d[8]] || '#N/A', s: x };
          else cell = { t: 's', v: '', s: x };
          if (kind === 0) pending = cell;
        } else cell = { t: 'n', v: f64(d, 6), s: x };
        if (!Number.isFinite(cell.v) && cell.t === 'n') cell = { t: 'e', v: '#NUM!', s: x };
        const cce = u16(d, 20), rgce = d.subarray(22, 22 + cce), rgcb = d.subarray(Math.min(22 + cce, d.length));
        out.formulas++;
        budget('formulaCells');
        if (rgce[0] === 0x01 && cce === 5) pendingExp.push({ r, c, cell, ar: u16(rgce, 1), ac: u16(rgce, 3) });
        else if (rgce[0] === 0x02 && cce === 5) { cell.fwhy = 'data-table'; }
        else { const t = book.formula(rgce, rgcb, index, r, c, false); if (t.text !== undefined) cell.f = t.text; else cell.fwhy = t.why; }
        put(r, c, cell);
        lastFormula = { r, c };
        break;
      }
      case R.STRING: if (pending) { const t = stringAcross(pieces(w, pos, d)); if (t.cut) book.counts.textDamaged++; if (t.s.length > 32767) book.counts.textCut++; pending.v = text(t.s.slice(0, 32767)); pending = null; } break;
      case R.SHRFMLA: case R.ARRAY: case R.TABLE: {
        if (d.length < 8) break;
        const range = { r1: u16(d, 0), r2: u16(d, 2), c1: d[4], c2: d[5] };
        const kind = type === R.SHRFMLA ? 'shared' : type === R.ARRAY ? 'array' : 'table';
        const at = kind === 'shared' ? 8 : 12;
        let rgce = null, rgcb = null;
        if (kind !== 'table' && d.length >= at + 2) { const cce = u16(d, at); rgce = d.subarray(at + 2, at + 2 + cce); rgcb = d.subarray(Math.min(at + 2 + cce, d.length)); }
        const e = { kind, range, rgce, rgcb };
        budget('parts');
        shared.set(`${range.r1},${range.c1}`, e);
        if (lastFormula) shared.set(`${lastFormula.r},${lastFormula.c}`, shared.get(`${lastFormula.r},${lastFormula.c}`) || e);
        break;
      }
      case R.MERGECELLS: {
        const n = d.length >= 2 ? u16(d, 0) : 0;
        for (let j = 0; j < n && 2 + 8 * j + 8 <= d.length; j++) { const o = 2 + 8 * j; budget('parts'); out.merges.push([u16(d, o), u16(d, o + 4), u16(d, o + 2), u16(d, o + 6)]); }
        break;
      }
      case R.ROW: {
        if (d.length < 16) break;
        const r = u16(d, 0), ht = u16(d, 6) & 0x7fff, fl = u16(d, 12), xf = u16(d, 14) & 0xfff;
        const x = row(r);
        x.ht = ht / 20; x.custom = !!(fl & 0x40); x.hidden = !!(fl & 0x20); x.level = fl & 7; x.collapsed = !!(fl & 0x10);
        if (fl & 0x80) x.s = xf;
        break;
      }
      case R.COLINFO: {
        if (d.length < 10) break;
        const a = u16(d, 0), z = Math.min(u16(d, 2), 255), fl = u16(d, 8);
        if (a > 255) break;
        budget('parts');
        out.cols.push({ min: a, max: z, width: u16(d, 4) / 256, s: u16(d, 6), hidden: !!(fl & 1), custom: !!(fl & 2), level: (fl >> 8) & 7, collapsed: !!(fl & 0x1000) });
        break;
      }
      case R.DEFAULTROWHEIGHT: if (d.length >= 4) { const fl = u16(d, 0); out.format.rowHeight = u16(d, 2) / 20; out.format.customHeight = !!(fl & 1); out.format.zeroHeight = !!(fl & 2); } break;
      case R.DEFCOLWIDTH: if (d.length >= 2) out.format.baseColWidth = u16(d, 0); break;
      case R.STANDARDWIDTH: if (d.length >= 2) out.format.colWidth = u16(d, 0) / 256; break;
      case R.WSBOOL: if (d.length >= 2) { const fl = u16(d, 0); out.fitToPage = !!(fl & 0x100); out.outline.below = !!(fl & 0x40); out.outline.right = !!(fl & 0x80); out.transition = { eval: !!(fl & 0x4000), entry: !!(fl & 0x8000) }; } break;
      case R.WINDOW2: {
        if (d.length < 6) break;
        const fl = u16(d, 0);
        out.view = { formulas: !!(fl & 1), grid: !!(fl & 2), headers: !!(fl & 4), frozen: !!(fl & 8), zeros: !!(fl & 16), rtl: !!(fl & 64), outline: !!(fl & 128), selected: !!(fl & 0x200), pageBreaks: !!(fl & 0x800), gridIcv: fl & 32 || d.length < 8 ? 64 : u16(d, 6), top: u16(d, 2), left: u16(d, 4), zoom: d.length >= 14 ? u16(d, 12) : 0 };
        break;
      }
      case R.SCL: if (d.length >= 4 && u16(d, 2)) out.view.scl = Math.round((100 * u16(d, 0)) / u16(d, 2)); break;
      case R.PANE: if (d.length >= 8) out.pane = { x: u16(d, 0), y: u16(d, 2), top: u16(d, 4), left: u16(d, 6) }; break;
      case R.HLINK: {
        const l = readLink(d);
        budget('parts'); budget('links');
        if (l) out.links.push(l); else out.linksLeft++;
        break;
      }
      case R.HLINKTOOLTIP: if (d.length > 12) { budget('parts'); let s = ''; for (let q = 12; q + 1 < d.length; q += 2) { const ch = u16(d, q); if (!ch) break; s += String.fromCharCode(ch); } tooltips.push({ r: u16(d, 4), c: u16(d, 8), s }); } break;
      case R.OBJ: {
        if (d.length < 6 || u16(d, 0) !== 0x15) break;
        const ot = u16(d, 4);
        const kind = ot === 5 ? 'chart' : ot === 8 ? pictureKind(d) : ot === 25 ? null : ot === 20 ? 'dropdown' : [7, 11, 12, 13, 14, 15, 16, 17, 18, 19].includes(ot) ? 'control' : ot === 0 ? null : 'shape';
        if (kind === 'dropdown') dropdowns++;
        else if (kind) count(out.objects, kind);
        break;
      }
      case R.NOTE: out.comments++; break;
      case R.CF: case R.CF12: out.condFormats++; break;
      case R.DV: out.validations++; break;
      case R.AUTOFILTERINFO: if (d.length >= 2) autoFilterButtons = u16(d, 0); break;
      case R.AUTOFILTER: case R.AUTOFILTER12: out.filters++; break;
      case R.SXVIEW: out.pivots++; break;
      case R.SHEETEXT: if (d.length >= 20) { const icv = u32(d, 16) & 0x7f; out.tabColor = icv; } break;
      case R.PROTECT: if (d.length >= 2 && u16(d, 0)) (out.protect ||= {}).sheet = true; break;
      case R.PASSWORD: if (d.length >= 2 && u16(d, 0)) (out.protect ||= {}).password = u16(d, 0); break;
      case R.OBJPROTECT: if (d.length >= 2 && u16(d, 0)) (out.protect ||= {}).objects = true; break;
      case R.SCENPROTECT: if (d.length >= 2 && u16(d, 0)) (out.protect ||= {}).scenarios = true; break;
      case R.LEFTMARGIN: if (d.length >= 8) out.margins.left = f64(d, 0); break;
      case R.RIGHTMARGIN: if (d.length >= 8) out.margins.right = f64(d, 0); break;
      case R.TOPMARGIN: if (d.length >= 8) out.margins.top = f64(d, 0); break;
      case R.BOTTOMMARGIN: if (d.length >= 8) out.margins.bottom = f64(d, 0); break;
      case R.SETUP: if (d.length >= 34) { const fl = u16(d, 10); out.setup = { paper: u16(d, 0), scale: u16(d, 2), start: (u16(d, 4) << 16) >> 16, fitW: u16(d, 6), fitH: u16(d, 8), ltr: !!(fl & 1), portrait: !!(fl & 2), noPrinter: !!(fl & 4), bw: !!(fl & 8), draft: !!(fl & 16), usePage: !!(fl & 128), header: f64(d, 16), footer: f64(d, 24), copies: u16(d, 32) }; } break;
      case R.HEADER: if (d.length >= 3) out.header = xlString(d, 0, false).s; break;
      case R.FOOTER: if (d.length >= 3) out.footer = xlString(d, 0, false).s; break;
      case R.HCENTER: if (d.length >= 2) out.print.h = !!u16(d, 0); break;
      case R.VCENTER: if (d.length >= 2) out.print.v = !!u16(d, 0); break;
      case R.PRINTGRID: if (d.length >= 2) out.print.grid = !!u16(d, 0); break;
      case R.PRINTROWCOL: if (d.length >= 2) out.print.headings = !!u16(d, 0); break;
      case R.HPAGEBREAKS: case R.VPAGEBREAKS: {
        const n = d.length >= 2 ? u16(d, 0) : 0;
        for (let j = 0; j < n && 2 + 6 * j + 6 <= d.length; j++) budget('parts'), (type === R.HPAGEBREAKS ? out.rowBreaks : out.colBreaks).push([u16(d, 2 + 6 * j), u16(d, 4 + 6 * j), u16(d, 6 + 6 * j)]);
        break;
      }
      case R.HEADERFOOTER: { // the headers and footers of even pages and of the first page (the GUID is not zero for a custom view's)
        if (d.length < 38) { book.counts.damaged++; break; }
        if (d.subarray(12, 28).some((v) => v)) break;
        const fl = u16(d, 28), hf = { even: !!(fl & 1), first: !!(fl & 2), scale: !!(fl & 4), align: !!(fl & 8) };
        let q = 38;
        ['evenHeader', 'evenFooter', 'firstHeader', 'firstFooter'].forEach((k, j) => { if (!u16(d, 30 + 2 * j)) return; const t = xlString(d, q, false); hf[k] = t.s; q = t.end; });
        out.hf = hf;
        break;
      }
      case R.PLV: if (d.length >= 16) { out.view.pageLayout = !!(u16(d, 14) & 1); out.view.plvZoom = u16(d, 12); } break;
      case R.FEATHDR: if (d.length >= 23 && u16(d, 12) === 2 && u32(d, 15) === 0xffffffff) out.protectFlags = u32(d, 19); break;
      case R.FEAT: count(book.counts.parts, { 2: 'protectedRange', 3: 'errorCheck', 4: 'smartTag' }[d.length >= 14 ? u16(d, 12) : 0] || 'feature'); break;
      case R.CALCMODE: if (d.length >= 2) book.calc.mode ??= u16(d, 0); break;
      case R.CALCCOUNT: if (d.length >= 2) book.calc.count ??= u16(d, 0); break;
      case R.CALCITER: if (d.length >= 2) book.calc.iterate ??= u16(d, 0) === 1; break;
      case R.CALCDELTA: if (d.length >= 8) book.calc.delta ??= f64(d, 0); break;
      case R.WINPROTECT: case R.WINDOW1: break; // (settings of the workbook some programs write in each sheet too)
      case R.CALCREFMODE: if (d.length >= 2) book.calc.a1 ??= u16(d, 0) !== 0; break;
      case R.CALCSAVE: if (d.length >= 2) book.calc.onSave ??= u16(d, 0) !== 0; break;
      default: other(book, type);
    }
  });
  // formulas kept in ShrFmla, Array and Table records
  for (const p of pendingExp) {
    const e = shared.get(`${p.ar},${p.ac}`);
    if (!e) { p.cell.fwhy = 'damaged'; continue; }
    if (e.kind === 'table') { p.cell.fwhy = 'data-table'; continue; }
    if (e.kind === 'array') {
      if (p.r === e.range.r1 && p.c === e.range.c1) {
        const t = e.rgce ? book.formula(e.rgce, e.rgcb, index, p.r, p.c, false) : { why: 'damaged' };
        if (t.text !== undefined) { p.cell.f = t.text; p.cell.arr = `${colName(e.range.c1)}${e.range.r1 + 1}:${colName(e.range.c2)}${e.range.r2 + 1}`; e.ok = true; } else { p.cell.fwhy = t.why; e.why = t.why; }
      } else p.cell.inArray = e;
      continue;
    }
    const t = e.rgce ? book.formula(e.rgce, e.rgcb, index, p.r, p.c, true) : { why: 'damaged' };
    if (t.text !== undefined) p.cell.f = t.text; else p.cell.fwhy = t.why;
  }
  // the other cells of an array formula: carried with the first cell when it was, else values
  for (const p of pendingExp) if (p.cell.inArray) { const e = p.cell.inArray; delete p.cell.inArray; if (!e.ok) p.cell.fwhy = e.why || 'damaged'; else p.cell.arrMember = 1; }
  for (const r of out.rows.values()) for (const cell of r.cells) if (cell && cell.fwhy) count(out.values, cell.fwhy);
  out.kept = out.formulas - [...out.values.values()].reduce((a, n) => a + n, 0); // as formulas, or as cells of an array formula
  // tooltips go with the link of the same first cell
  for (const t of tooltips) { const l = out.links.find((k) => k.r1 === t.r && k.c1 === t.c); if (l) l.tooltip = t.s; }
  // autofilter buttons are drop-down objects too
  const extraDrops = Math.max(0, dropdowns - autoFilterButtons);
  if (extraDrops) count(out.objects, 'control', extraDrops);
  if (out.pane && !out.view.frozen) { out.splits = 1; out.pane = null; }
  out.autoFilter = autoFilterButtons > 0;
  // the totals
  const c = book.counts;
  for (const [k, n] of out.values) count(c.formulaValues, k, n);
  for (const [k, n] of out.objects) count(c.objects, k, n);
  c.comments += out.comments; c.condFormats += out.condFormats; c.validations += out.validations; c.filters += out.filters; c.pivots += out.pivots; c.rich += out.rich; c.phonetic += out.phonetic; c.linksLeft += out.linksLeft; c.splits += out.splits;
  return out;
}

// An Obj of the picture kind: a picture, an embedded or linked object of another program shown as one (it has an FtPictFmla,
// 0x09), or a control drawn so (FtPioGrbit fCtl); a picture of cells (fCamera) is a picture
function pictureKind(d) {
  let control = false, camera = false;
  for (let q = 4 + u16(d, 2); q + 4 <= d.length;) {
    const ft = u16(d, q), n = u16(d, q + 2);
    if (ft === 0) break;
    if (ft === 0x08 && q + 6 <= d.length) { const fl = u16(d, q + 4); control = !!(fl & 0x10); camera = !!(fl & 0x80); }
    if (ft === 0x09 && n) return control ? 'control' : camera ? 'picture' : 'object';
    q += 4 + n;
  }
  return 'picture';
}

// HLink: { r1, c1, r2, c2, url?, location?, tooltip? } or null when its target is a kind this reader does not know
const URL_MONIKER = [0xe0, 0xc9, 0xea, 0x79, 0xf9, 0xba, 0xce, 0x11, 0x8c, 0x82, 0x00, 0xaa, 0x00, 0x4b, 0xa9, 0x0b];
const FILE_MONIKER = [0x03, 0x03, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0xc0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x46];
function readLink(d) {
  try {
    if (d.length < 32) return null;
    const l = { r1: u16(d, 0), r2: u16(d, 2), c1: u16(d, 4), c2: u16(d, 6) };
    if (l.c1 > 255 || l.c2 > 255) return null;
    const fl = u32(d, 28);
    let p = 32;
    const hstr = () => { const n = u32(d, p); p += 4; if (n > 32768 || p + 2 * n > d.length) throw new Error('cut'); let s = ''; for (let j = 0; j < n; j++) { const ch = u16(d, p + 2 * j); if (!ch) break; s += String.fromCharCode(ch); } p += 2 * n; return s; };
    if (fl & 0x10) hstr(); // display name
    if (fl & 0x80) hstr(); // target frame
    if (fl & 1) {
      if (fl & 0x100) l.url = hstr();
      else {
        const id = d.subarray(p, p + 16); p += 16;
        const same = (a) => a.every((v, i) => id[i] === v);
        if (same(URL_MONIKER)) {
          const n = u32(d, p); p += 4;
          let s = '';
          for (let q = p; q + 1 < p + n && q + 1 < d.length; q += 2) { const ch = u16(d, q); if (!ch) break; s += String.fromCharCode(ch); }
          p += n;
          l.url = s;
        } else if (same(FILE_MONIKER)) {
          const anti = u16(d, p), alen = u32(d, p + 2);
          let a = '';
          for (let q = p + 6; q < p + 6 + alen - 1 && q < d.length; q++) a += String.fromCharCode(d[q]);
          p += 6 + alen + 2 + 2 + 16 + 4;
          const ub = u32(d, p); p += 4;
          let path = a;
          if (ub) { const nb = u32(d, p); p += 4 + 2; let s = ''; for (let q = p; q + 1 < p + nb; q += 2) s += String.fromCharCode(u16(d, q)); p += nb; path = s; }
          l.url = '../'.repeat(anti) + path;
          l.file = true;
        } else return null;
      }
    }
    if (fl & 8) l.location = hstr();
    if (l.url === undefined && l.location === undefined) return null;
    if (l.url !== undefined && !l.url) return null;
    return l;
  } catch { return null; }
}
