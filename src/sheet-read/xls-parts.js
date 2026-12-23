// What an .xls workbook (BIFF8) holds besides the cells, formulas, styles and layout that xls-book.js reads: every other
// record kind of [MS-XLS] v20250819 2.3.2 either counted under a name the page has words for (LEFT) or listed as saying
// nothing a copy is missing (NONE, with the reason); a kind in neither list is counted by its number. The parts of the
// compound file besides the workbook stream the same way, and the document properties ([MS-OLEPS] property sets in the
// streams \005SummaryInformation and \005DocumentSummaryInformation, [MS-OSHARED] 2.3.3).

const u16 = (b, o) => b[o] | (b[o + 1] << 8);
const u32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16)) + b[o + 3] * 0x1000000;

// Record kinds that are parts of the workbook the copy does not have: number -> the name they are counted under
export const LEFT = {
  0x0872: 'table', 0x0878: 'table',             // Feature11, Feature12: a table (called a list before Excel 2007); its cells are cells
  0x00e9: 'background',                         // BkHim: a sheet's background picture
  0x0866: 'headerPicture',                      // HFPicture: the drawing of a header or footer
  0x00af: 'scenario',                           // SCENARIO, one each
  0x01a9: 'customView',                         // UserBView: a custom view of the workbook, one each
  0x01ad: 'query',                              // Qsi: a range filled by a query (a web page, a text file, a database)
  0x0051: 'consolidation', 0x0052: 'consolidation', 0x01b5: 'consolidation', // DConRef, DConName, DConBin: a source range of Data > Consolidate (in the globals: of a pivot table)
  0x086c: 'watch',                              // CellWatch: a cell of the Watch Window
  0x0801: 'webPublish',                         // WebPub: a range published as a web page
  0x088f: 'tableStyle',                         // TableStyle: a table or pivot table style the user made
  0x0060: 'template',                           // Template: the file is a template
  0x00b8: 'routing',                            // DocRoute: a routing slip
};
// Kinds that hold nothing the copy is missing
export const NONE = new Set([
  // about the file, not its contents: BOF, EOF, Continue, CodePage, WriteAccess (the user who last had it open), Backup,
  // the interface records, DSF, Excel9File, RecalcId, UsesELFs, the sheet numbers for change tracking, Compat12, BookExt,
  // the picture compression setting, the calculation threads, the VBA type library, ForceFullCalculation
  0x0809, 0x000a, 0x003c, 0x0042, 0x005c, 0x0040, 0x00c1, 0x00e1, 0x00e2, 0x0161, 0x01c0, 0x01c1, 0x0160, 0x013d, 0x088c, 0x0863, 0x089b, 0x089a, 0x0897, 0x08a3, 0x0061, 0x01c2,
  // indexes and sizes a reader works out again: ExtSST, Index, DBCell, Dimensions, GridSet, Guts, DropDownObjIds
  0x00ff, 0x020b, 0x00d7, 0x0200, 0x0082, 0x0080, 0x0874,
  // BookBool, RefreshAll, HideObj, OleObjectSize, Uncalced, BuiltInFnGroupCount and the names of function categories, Prot4RevPass
  // (its Prot4Rev is counted), WriteProtect (its FileSharing is read)
  0x00da, 0x01b7, 0x008d, 0x00de, 0x005e, 0x009c, 0x009a, 0x0898, 0x0899, 0x01bc, 0x0086,
  // the VBA project's records and sheet code names (macros are counted from the project itself), a name published to a server
  0x00d3, 0x01bd, 0x01ba, 0x0893,
  // where the cursor was, the settings of one printer, the settings of the last sort (the rows are stored sorted)
  0x001d, 0x004d, 0x0090, 0x0895,
  // colours of Excel 2007 and later: read as XFExt (counted) and the palette colour stored with each cell
  0x0896, 0x0892, 0x087c, 0x105c, 0x088d, 0x088e, 0x0890,
  // the heads and continuations of parts counted by another record: drawings (counted by Obj), conditional formats (CF),
  // data validation (Dv), filters (AutoFilter), tables (Feature11), scenarios (Scenario), consolidation (DConRef)
  0x00eb, 0x00ec, 0x00ed, 0x01b6, 0x01b0, 0x0879, 0x087b, 0x01b2, 0x009b, 0x0871, 0x0875, 0x0877, 0x0812, 0x087f, 0x00ae, 0x0050, 0x01aa, 0x01ab, 0x00b9,
  // queries and connections, counted by Qsi and DConn
  0x00dc, 0x0802, 0x0803, 0x0804, 0x0805, 0x0806, 0x0807, 0x080a, 0x080b, 0x0876,
  // pivot tables, counted by SxView
  0x00b1, 0x00b2, 0x00b4, 0x00b5, 0x00b6, 0x00c5, 0x00c6, 0x00c7, 0x00c8, 0x00c9, 0x00ca, 0x00cb, 0x00cc, 0x00cd, 0x00ce, 0x00cf, 0x00d0, 0x00d1, 0x00d2, 0x00d5, 0x00d8, 0x00d9, 0x00e3,
  0x00f0, 0x00f1, 0x00f2, 0x00f4, 0x00f5, 0x00f6, 0x00f7, 0x00f8, 0x00f9, 0x00fb, 0x0100, 0x0103, 0x0122, 0x01bb, 0x080c, 0x080d, 0x080e, 0x080f, 0x0810, 0x0858, 0x0864,
  // cube functions' members and live data, kept as the values of their formulas; the saved values of links; furigana settings (the text
  // itself is counted); ranges named by their labels (their formulas are kept as values)
  0x0884, 0x0885, 0x0886, 0x0887, 0x0888, 0x0889, 0x088a, 0x0813, 0x0059, 0x005a, 0x00ef, 0x015f, 0x01b9,
]);

// The parts of the compound file: its streams' names -> what they are counted under. The workbook's own stream, the
// Excel 5.0/95 copy of it (Book), the property sets, the macros and what belongs to a part already counted (a pivot
// table's saved source data, an embedded object's own files, the state of controls) are not named here.
export function streamsLeft(names) {
  const out = new Map(), seen = new Set();
  for (const n of names) {
    const top = n.split('/')[0];
    if (top === 'revision log' || top === 'user names') out.set('sharing', 1);
    else if (top === '_signatures' || top === '_xmlsignatures') out.set('signature', 1);
    else if (top === 'msodatastore') { const item = n.split('/')[1]; if (item && !seen.has(item)) { seen.add(item); out.set('customXml', (out.get('customXml') || 0) + 1); } }
  }
  return out;
}

// ---------- number formats ----------
// The built-in formats 27 to 36 and 50 to 58 are dates and times whose form depends on the language of the program
// (ISO/IEC 29500-1 18.8.30, the tables zh-tw, zh-cn, ja-jp and ko-kr); an .xls file names them by number only. Here by the
// country codes of [MS-XLS] 2.4.63 Country, in the order of the ids.
const EAST_ASIAN = {
  886: ['[$-404]e/m/d', '[$-404]e"年"m"月"d"日"', '[$-404]e"年"m"月"d"日"', 'm/d/yy', 'yyyy"年"m"月"d"日"', 'hh"時"mm"分"', 'hh"時"mm"分"ss"秒"', '上午/下午hh"時"mm"分"', '上午/下午hh"時"mm"分"ss"秒"', '[$-404]e/m/d', '[$-404]e/m/d', '[$-404]e"年"m"月"d"日"', '上午/下午hh"時"mm"分"', '上午/下午hh"時"mm"分"ss"秒"', '[$-404]e"年"m"月"d"日"', '上午/下午hh"時"mm"分"', '上午/下午hh"時"mm"分"ss"秒"', '[$-404]e/m/d', '[$-404]e"年"m"月"d"日"'],
  86: ['yyyy"年"m"月"', 'm"月"d"日"', 'm"月"d"日"', 'm-d-yy', 'yyyy"年"m"月"d"日"', 'h"时"mm"分"', 'h"时"mm"分"ss"秒"', '上午/下午h"时"mm"分"', '上午/下午h"时"mm"分"ss"秒"', 'yyyy"年"m"月"', 'yyyy"年"m"月"', 'm"月"d"日"', 'yyyy"年"m"月"', 'm"月"d"日"', 'm"月"d"日"', '上午/下午h"时"mm"分"', '上午/下午h"时"mm"分"ss"秒"', 'yyyy"年"m"月"', 'm"月"d"日"'],
  81: ['[$-411]ge.m.d', '[$-411]ggge"年"m"月"d"日"', '[$-411]ggge"年"m"月"d"日"', 'm/d/yy', 'yyyy"年"m"月"d"日"', 'h"時"mm"分"', 'h"時"mm"分"ss"秒"', 'yyyy"年"m"月"', 'm"月"d"日"', '[$-411]ge.m.d', '[$-411]ge.m.d', '[$-411]ggge"年"m"月"d"日"', 'yyyy"年"m"月"', 'm"月"d"日"', '[$-411]ggge"年"m"月"d"日"', 'yyyy"年"m"月"', 'm"月"d"日"', '[$-411]ge.m.d', '[$-411]ggge"年"m"月"d"日"'],
  82: ['yyyy"年" mm"月" dd"日"', 'mm-dd', 'mm-dd', 'mm-dd-yy', 'yyyy"년" mm"월" dd"일"', 'h"시" mm"분"', 'h"시" mm"분" ss"초"', 'yyyy-mm-dd', 'yyyy-mm-dd', 'yyyy"年" mm"月" dd"日"', 'yyyy"年" mm"月" dd"日"', 'mm-dd', 'yyyy-mm-dd', 'yyyy-mm-dd', 'mm-dd', 'yyyy-mm-dd', 'yyyy-mm-dd', 'yyyy"年" mm"月" dd"日"', 'mm-dd'],
};
// 32 is a time and 33 a time with seconds in every one of those languages; 34, 35, 52, 53, 55 and 56 are a time in some and
// a date in others, so both are shown; the others are dates
const NEUTRAL = { 32: 'hh:mm', 33: 'hh:mm:ss', 34: 'yyyy-mm-dd hh:mm', 35: 'yyyy-mm-dd hh:mm', 52: 'yyyy-mm-dd hh:mm', 53: 'yyyy-mm-dd hh:mm', 55: 'yyyy-mm-dd hh:mm', 56: 'yyyy-mm-dd hh:mm' };
// The code of a format id the file does not define, for the countries it was saved under (the program's language first,
// then the system's): { code } when the language is known, { code, guessed: true } when it is not, null for other ids.
export function localFormat(id, countries) {
  const k = id >= 27 && id <= 36 ? id - 27 : id >= 50 && id <= 58 ? id - 40 : -1;
  if (k < 0) return null;
  const c = countries.find((x) => EAST_ASIAN[x]);
  return c ? { code: EAST_ASIAN[c][k] } : { code: NEUTRAL[id] || 'yyyy-mm-dd', guessed: true };
}

// ---------- document properties ----------
// The strings and dates of the two standard property sets as an .xlsx holds them: { title, subject, creator, keywords,
// description, lastModifiedBy, category, manager, company, created, modified }, the number of custom properties, and
// the number of texts in a code page this browser cannot read (unread). bytes: the streams' bytes or null.
const PROPS = { 2: 'title', 3: 'subject', 4: 'creator', 5: 'keywords', 6: 'description', 8: 'lastModifiedBy', 12: 'created', 13: 'modified' };
const DOC_PROPS = { 2: 'category', 14: 'manager', 15: 'company' };
const DOC_SECTION = 0xd5cdd502, CUSTOM_SECTION = 0xd5cdd505; // the first 4 bytes of FMTID_DocSummaryInformation and FMTID_UserDefinedProperties
const PAGES = { 932: 'shift_jis', 936: 'gbk', 949: 'euc-kr', 950: 'big5', 874: 'windows-874', 10000: 'macintosh', 1200: 'utf-16le', 65001: 'utf-8', 20866: 'koi8-r' };
const MAX_PROPS = 4096, MAX_CHARS = 32767;
export function docProps(summary, docSummary) {
  const out = { props: {}, custom: 0, unread: 0 };
  for (const [b, names, first] of [[summary, PROPS, true], [docSummary, DOC_PROPS, false]]) {
    if (!b || b.length < 48 || u16(b, 0) !== 0xfffe) continue;
    const sets = Math.min(u32(b, 24), 4);
    for (let k = 0; k < sets && 28 + 20 * k + 20 <= b.length; k++) {
      const fmt = u32(b, 28 + 20 * k), at = u32(b, 44 + 20 * k);
      const custom = !first && fmt === CUSTOM_SECTION;
      if (!custom && (first ? k > 0 : fmt !== DOC_SECTION)) continue;
      try { section(b, at, custom ? null : names, out); } catch (e) { if (!(e instanceof RangeError)) throw e; out.unread++; }
    }
  }
  return out;
}
function section(b, at, names, out) {
  const need = (o, n) => { if (o + n > b.length) throw new RangeError('cut'); return o; };
  const n = Math.min(u32(b, need(at + 4, 4)), MAX_PROPS), list = [];
  need(at + 8, 8 * n);
  let page = 1252;
  for (let k = 0; k < n; k++) { const id = u32(b, at + 8 + 8 * k), o = at + u32(b, at + 12 + 8 * k); if (id === 1) page = u16(b, need(o, 6) + 4); else list.push([id, o]); }
  if (!names) { // custom properties: counted, without the dictionary (0), the language (0x80000000) and the two the program keeps for itself
    const own = ownNames(b, (list.find(([id]) => id === 0) || [])[1], page);
    out.custom += list.filter(([id]) => id >= 2 && id < 0x80000000 && !own.has(id)).length;
    return;
  }
  for (const [id, o] of new Map(list)) { // (each id once, the last one: many entries may point at one long text)
    const name = names[id];
    if (!name) continue;
    const type = u16(b, need(o, 8));
    if (type === 0x40) { const d = fileTime(u32(b, o + 4), u32(b, need(o + 8, 4))); if (d) out.props[name] = d; continue; }
    if (type !== 0x1e && type !== 0x1f) continue;
    const wide = type === 0x1f || page === 1200, len = u32(b, o + 4), size = type === 0x1f ? 2 * len : len;
    const s = decodeText(b.subarray(need(o + 8, size), o + 8 + size), wide ? 1200 : page);
    if (s === null) out.unread++; else if (s) out.props[name] = s;
  }
}
// ids of _PID_HLINKS (the links once more) and _PID_GUID (the dictionary: a count, then id, length, name each)
function ownNames(b, o, page) {
  const own = new Set();
  if (o === undefined || o + 4 > b.length) return own;
  let n = Math.min(u32(b, o), MAX_PROPS), p = o + 4;
  for (; n > 0 && p + 8 <= b.length; n--) {
    const id = u32(b, p), len = u32(b, p + 4), size = page === 1200 ? (2 * len + 3) & ~3 : len;
    if (p + 8 + size > b.length) break;
    if (/^_PID_(HLINKS|GUID)$/.test(decodeText(b.subarray(p + 8, p + 8 + size), page === 1200 ? 1200 : 1252) || '')) own.add(id);
    p += 8 + size;
  }
  return own;
}
function decodeText(bytes, page) {
  let s;
  if (bytes.every((x) => x < 0x80) && page !== 1200) { const l = []; for (let k = 0; k < Math.min(bytes.length, MAX_CHARS); k++) l.push(String.fromCharCode(bytes[k])); s = l.join(''); }
  else { try { s = new TextDecoder(PAGES[page] || `windows-${page}`).decode(bytes); } catch { return null; } }
  const end = s.indexOf('\u0000');
  return (end < 0 ? s : s.slice(0, end)).slice(0, MAX_CHARS).trim();
}
// FILETIME (100 ns since 1601) as an ISO date, or null when it is not a date from 1970 to 9999
function fileTime(lo, hi) {
  const ms = (hi * 4294967296 + lo) / 10000 - 11644473600000;
  return ms > 0 && ms < 253402300800000 ? new Date(ms).toISOString().replace(/\.\d+Z$/, 'Z') : null;
}
