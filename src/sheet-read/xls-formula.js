// The formulas of .xls (BIFF8) as the text an .xlsx holds, from Microsoft's [MS-XLS] v20250819: Rgce and RgbExtra
// (2.5.198.103, 2.5.198.104), the Ptg tokens (2.5.198.25 and the sections after it: operators, operands, PtgFunc and
// PtgFuncVar with the Ftab table of 2.5.198.17, PtgAttr, the Mem tokens, the 3-D references through XTI 2.5.344 and
// SupBook 2.4.271, PtgName and PtgNameX), ColRelU 2.5.51, RgceLoc and RgceLocRel (2.5.198.109, 2.5.198.111: offsets of
// shared formulas wrap at 65,536 rows and 256 columns), PtgExtraArray with SerAr (2.5.198.59, 2.5.198.112 to 2.5.198.117).
//
// toText(rgce, rgcb, ctx) gives { text } or { why }: a formula is either written out in full or not at all (the why
// says which part could not be: a token this reader does not know, a reference to another workbook, a macro sheet
// function, a data table, ...). Nothing is calculated.

import { FTAB } from './xls-ftab.js';

const u16 = (b, o) => b[o] | (b[o + 1] << 8);
const i16 = (b, o) => (u16(b, o) << 16) >> 16;
const u32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16)) + b[o + 3] * 0x1000000;
const f64 = (b, o) => new DataView(b.buffer, b.byteOffset + o, 8).getFloat64(0, true);

export const ERRORS = { 0x00: '#NULL!', 0x07: '#DIV/0!', 0x0f: '#VALUE!', 0x17: '#REF!', 0x1d: '#NAME?', 0x24: '#NUM!', 0x2a: '#N/A', 0x2b: '#GETTING_DATA' };
const BUILTIN_NAMES = ['Consolidate_Area', 'Auto_Open', 'Auto_Close', 'Extract', 'Database', 'Criteria', 'Print_Area', 'Print_Titles', 'Recorder', 'Data_Form', 'Auto_Activate', 'Auto_Deactivate', 'Sheet_Title', '_FilterDatabase'];
export const builtinName = (code) => BUILTIN_NAMES[code];

export function colName(c) { let s = ''; c++; while (c > 0) { const m = (c - 1) % 26; s = String.fromCharCode(65 + m) + s; c = Math.floor((c - 1) / 26); } return s; }

// A sheet name as a formula writes it: quoted unless it is plain ASCII letters, digits, _ and . that cannot be read
// as a cell reference (Q1, R1C1, R, C2) or a value. Every sheet name of a formula or a defined name goes through here.
export function sheetRef(name) {
  if (/^[A-Za-z_][A-Za-z0-9_.]*$/.test(name) && !/^[A-Za-z]{1,3}\d+$/.test(name) && !/^(?:[Rr]\d*)?(?:[Cc]\d*)?$/.test(name) && !/^(TRUE|FALSE)$/i.test(name)) return name;
  return `'${name.replace(/'/g, "''")}'`;
}

// operator precedence (higher binds tighter); Excel's order: reference operators, negation, %, ^, * /, + -, &, comparison
const P = { atom: 100, range: 90, isect: 80, union: 70, neg: 60, pct: 55, pow: 50, mul: 40, add: 30, cat: 20, cmp: 10 };
const BIN = {
  0x03: ['+', P.add], 0x04: ['-', P.add], 0x05: ['*', P.mul], 0x06: ['/', P.mul], 0x07: ['^', P.pow], 0x08: ['&', P.cat],
  0x09: ['<', P.cmp], 0x0a: ['<=', P.cmp], 0x0b: ['=', P.cmp], 0x0c: ['>=', P.cmp], 0x0d: ['>', P.cmp], 0x0e: ['<>', P.cmp],
  0x0f: [' ', P.isect], 0x10: [',', P.union], 0x11: [':', P.range],
};

// What a hyperlink address is, judged on what is left after taking out spaces, controls and invisible characters (so
// " javascript:", "java\tscript:" or "java\u200bscript:" are seen as what a browser makes of them):
//   'web'      http:, https:, mailto:, ftp:
//   'file'     file:, a drive path (C:\…) or a network share (\\server\…)
//   'network-path' //host/… or /\host… (a browser reads it as another host, Windows as the share \\host\…: not a
//              place next to the workbook; the same as src/safe-out.js linkKind of the site)
//   'relative' no scheme (a file name or path next to the workbook)
//   'unsafe'   any other scheme (javascript:, vbscript:, data:, ms-…), or an address holding control or invisible
//              characters (a relationship target cannot carry them as written)
const INVISIBLE = /[\u0000-\u0020\u007f-\u00a0\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\u3164\ufe00-\ufe0f\ufeff\uffa0]/g;
export function linkKind(target) {
  const t = String(target);
  const bare = t.replace(INVISIBLE, '');
  if (/[\u0000-\u001f\u007f]/.test(t)) return 'unsafe';
  if (/^\\\\/.test(bare) || /^[a-z]:[\\/]/i.test(bare)) return 'file';
  if (/^[\\/]{2}/.test(bare)) return 'network-path';
  const m = /^([^:/?#]*):/.exec(bare);
  if (!m) return 'relative';
  const scheme = m[1].toLowerCase();
  if (['http', 'https', 'mailto', 'ftp'].includes(scheme)) return 'web';
  return scheme === 'file' ? 'file' : 'unsafe';
}

// ---------- functions newer than the .xls format ----------
// None is in the Ftab table: Excel saves a call of one in an .xls file as a call of a hidden name, _xlfn.<NAME> or
// _xlfn._xlws.<NAME>, defined as #NAME?. An .xlsx names them as [MS-XLSX] v20250819 2.2.2 writes them: these without a
// prefix (the predefined functions of 2.2.2.1),
const PLAIN = 'IFERROR SUMIFS COUNTIFS AVERAGEIF AVERAGEIFS ECMA.CEILING ISO.CEILING NETWORKDAYS.INTL WORKDAY.INTL';
// these with _xlfn. (the list of 2.2.3), and the two of WORKSHEET (_xlws.) with both. Of that list left out here: the
// functions that take a LAMBDA or names of their own (LET, LAMBDA, MAP …), whose names an .xls file has no form for that we have seen,
const FUTURE_LIST = 'ACOT ACOTH AGGREGATE ARABIC BASE BETA.DIST BETA.INV BINOM.DIST BINOM.DIST.RANGE BINOM.INV BITAND BITLSHIFT BITOR BITRSHIFT BITXOR CEILING.MATH CEILING.PRECISE CHISQ.DIST CHISQ.DIST.RT CHISQ.INV CHISQ.INV.RT CHISQ.TEST CHOOSECOLS CHOOSEROWS COMBINA CONCAT CONFIDENCE.NORM CONFIDENCE.T COT COTH COVARIANCE.P COVARIANCE.S CSC CSCH DAYS DECIMAL DROP ERF.PRECISE ERFC.PRECISE EXPAND EXPON.DIST F.DIST F.DIST.RT F.INV F.INV.RT F.TEST FILTERXML FLOOR.MATH FLOOR.PRECISE FORECAST.ETS FORECAST.ETS.CONFINT FORECAST.ETS.SEASONALITY FORECAST.ETS.STAT FORECAST.LINEAR FORMULATEXT GAMMA GAMMA.DIST GAMMA.INV GAMMALN.PRECISE GAUSS HSTACK HYPGEOM.DIST IFNA IFS IMCOSH IMCOT IMCSC IMCSCH IMSEC IMSECH IMSINH IMTAN ISFORMULA ISOWEEKNUM LOGNORM.DIST LOGNORM.INV MAXIFS MINIFS MODE.MULT MODE.SNGL MUNIT NEGBINOM.DIST NORM.DIST NORM.INV NORM.S.DIST NORM.S.INV NUMBERVALUE PDURATION PERCENTILE.EXC PERCENTILE.INC PERCENTRANK.EXC PERCENTRANK.INC PERMUTATIONA PHI POISSON.DIST QUARTILE.EXC QUARTILE.INC RANDARRAY RANK.AVG RANK.EQ RRI SEC SECH SEQUENCE SHEET SHEETS SKEW.P SORTBY STDEV.P STDEV.S SWITCH T.DIST T.DIST.2T T.DIST.RT T.INV T.INV.2T T.TEST TAKE TEXTAFTER TEXTBEFORE TEXTJOIN TEXTSPLIT TOCOL TOROW UNICHAR UNICODE UNIQUE VAR.P VAR.S VSTACK WEIBULL.DIST WRAPCOLS WRAPROWS XLOOKUP XOR Z.TEST';
const FUTURE = new Map([...PLAIN.split(' ').map((n) => [n, n]), ...FUTURE_LIST.split(' ').map((n) => [n, '_xlfn.' + n]), ...['FILTER', 'SORT'].map((n) => [n, '_xlfn._xlws.' + n])]);
// and the ones that read from outside the workbook: WEBSERVICE from the web, the CUBE functions from a data connection.
// A name that starts with _xl is the program's, not the user's (_xlfn., _xlpm., _xleta. …): what it is as a function,
// { fn } the text an .xlsx writes, or { why } its formula is kept as its value; null for any other name.
export function newerFunction(name) {
  if (!/^_xl[a-z]+\./i.test(name) || /^_xlnm\./i.test(name)) return null; // (_xlnm. starts the built-in names, Print_Area and the like)
  const m = /^_xlfn\.(?:_xlws\.)?([A-Za-z0-9_.]+)$/i.exec(name), n = m ? m[1].toUpperCase() : '';
  const fn = FUTURE.get(n);
  if (fn) return { fn };
  return { why: n === 'WEBSERVICE' ? 'web-function' : /^CUBE/.test(n) ? 'connection' : 'newer-function' };
}

// The functions of the Analysis ToolPak, an add-in of Excel until 2003 and built in since (each is a predefined function
// of [MS-XLSX] 2.2.2.1): an .xls file calls them as an add-in's, an .xlsx as its own. A function of any other add-in works
// only where that add-in is.
export const TOOLPAK = new Set('ACCRINT ACCRINTM AMORDEGRC AMORLINC BESSELI BESSELJ BESSELK BESSELY BIN2DEC BIN2HEX BIN2OCT COMPLEX CONVERT COUPDAYBS COUPDAYS COUPDAYSNC COUPNCD COUPNUM COUPPCD CUMIPMT CUMPRINC DEC2BIN DEC2HEX DEC2OCT DELTA DISC DOLLARDE DOLLARFR DURATION EDATE EFFECT EOMONTH ERF ERFC FACTDOUBLE FVSCHEDULE GCD GESTEP HEX2BIN HEX2DEC HEX2OCT IMABS IMAGINARY IMARGUMENT IMCONJUGATE IMCOS IMDIV IMEXP IMLN IMLOG10 IMLOG2 IMPOWER IMPRODUCT IMREAL IMSIN IMSQRT IMSUB IMSUM INTRATE ISEVEN ISODD LCM MDURATION MROUND MULTINOMIAL NETWORKDAYS NOMINAL OCT2BIN OCT2DEC OCT2HEX ODDFPRICE ODDFYIELD ODDLPRICE ODDLYIELD PRICE PRICEDISC PRICEMAT QUOTIENT RANDBETWEEN RECEIVED SERIESSUM SQRTPI TBILLEQ TBILLPRICE TBILLYIELD WEEKNUM WORKDAY XIRR XNPV YEARFRAC YIELD YIELDDISC YIELDMAT'.split(' '));

class Stop extends Error { constructor(why) { super(why); this.why = why; } }

// ctx: { row, col } of the cell (for RgceLocRel offsets; names give none), sheetName(itab) -> output name or null,
// ref3d(ixti) -> { first, last } output sheet names, or { why }, name(index) -> text or { why },
// nameX(ixti, index) -> text or { why } (both { text, fn: true } for the name of a function newer than the format,
// newerFunction below, and nameX { text, addin: true } for an add-in's function), copy: the text is for a copy that has no
// pivot table (GETPIVOTDATA stops with 'pivot') and no add-in (a function of an add-in stops with 'addin-function'), shared: true for the tokens of a shared formula or a name (PtgRefN, PtgAreaN),
// max: the longest text written (longer: { why: 'long' })
export function toText(rgce, rgcb, ctx) {
  try { return { text: decode(rgce, rgcb || new Uint8Array(0), ctx) }; } catch (e) {
    if (e instanceof Stop) return { why: e.why };
    if (e instanceof RangeError || e instanceof TypeError) return { why: 'damaged' };
    throw e;
  }
}

function decode(b, extra, ctx) {
  const st = [];
  let p = 0, x = 0; // x: position in RgbExtra
  const need = (n) => { if (p + n > b.length) throw new Stop('damaged'); };
  // ctx.max: a text longer than this is given up at once ('long'), so a formula whose text grows with every token costs
  // time and memory in step with its tokens, not with the square of them
  const max = ctx.max || Infinity;
  const push = (t, prec = P.atom) => { if (t.length > max) throw new Stop('long'); st.push({ t, p: prec }); };
  // (a newer function's name is a function's first operand, never a value)
  const value = (o) => { if (o.fn) throw new Stop('newer-function'); return o; };
  const pop = () => { if (!st.length) throw new Stop('damaged'); return value(st.pop()); };
  const pushName = (s) => { if (s.why) throw new Stop(s.why); push(s.text); if (s.fn || s.addin) { const o = st[st.length - 1]; o.fn = !!s.fn; o.addin = !!s.addin; } };
  const wrap = (o, min) => (o.p < min ? `(${o.t})` : o.t);
  const loc = (rw, cl, rel) => {
    const colRel = cl & 0x4000, rowRel = cl & 0x8000; // ColRelU 2.5.51: bit 14 colRelative, bit 15 rowRelative
    let r = rw, c = cl & 0x3fff;
    if (rel) {
      if (rowRel) r = (ctx.row + r) & 0xffff;
      if (colRel) c = (ctx.col + c) & 0xff;
    }
    if (c > 255) throw new Stop('damaged');
    return { r, c, rowRel, colRel };
  };
  const cellText = (l) => `${l.colRel ? '' : '$'}${colName(l.c)}${l.rowRel ? '' : '$'}${l.r + 1}`;
  const areaText = (a, z) => {
    // every row of the .xls sheet: whole columns (an .xlsx sheet has more rows); every column: whole rows
    if (a.r === 0 && z.r === 0xffff) return `${a.colRel ? '' : '$'}${colName(a.c)}:${z.colRel ? '' : '$'}${colName(z.c)}`;
    if (a.c === 0 && z.c === 0xff) return `${a.rowRel ? '' : '$'}${a.r + 1}:${z.rowRel ? '' : '$'}${z.r + 1}`;
    return `${cellText(a)}:${cellText(z)}`;
  };
  const sheets = (ixti) => {
    const s = ctx.ref3d(ixti);
    if (s.why) throw new Stop(s.why);
    if (s.deleted) return null;
    return s.first === s.last ? sheetRef(s.first) : sheetRef(`${s.first}:${s.last}`);
  };
  const prefix3d = (ixti) => { const s = sheets(ixti); return s === null ? null : s + '!'; };
  const funcName = (iftab) => {
    const e = FTAB[iftab];
    if (!e) throw new Stop('function');
    const [name, n] = e.split(':');
    if (name.startsWith('!')) throw new Stop(iftab === 255 ? 'function' : 'macro-function');
    return { name, n: Number(n) };
  };
  // RTD fetches data from a program on the computer; HYPERLINK to an address written in the formula that is not a web,
  // mail, file or relative one is the same as a hyperlink of that kind, which the copy leaves out
  const guard = (name, a) => {
    if (name === 'RTD') throw new Stop('rtd');
    if (name === 'GETPIVOTDATA' && ctx.copy) throw new Stop('pivot');
    if (name === 'HYPERLINK' && /^".*"$/s.test(a[0] || '') && linkKind(a[0].slice(1, -1).replace(/""/g, '"')) === 'unsafe') throw new Stop('unsafe-link');
    return a;
  };
  const args = (n) => { if (st.length < n) throw new Stop('damaged'); return st.splice(st.length - n, n).map((o) => (value(o).p === P.union ? `(${o.t})` : o.t)); };

  while (p < b.length) {
    const ptg = b[p++];
    if (ptg >= 0x03 && ptg <= 0x11) {
      const [op, prec] = BIN[ptg];
      const r = pop(), l = pop();
      push(`${wrap(l, prec)}${op}${wrap(r, prec + 1)}`, prec); // operators of one level group from the left
      continue;
    }
    switch (ptg) {
      case 0x01: case 0x02: throw new Stop(ptg === 0x02 ? 'data-table' : 'shared'); // PtgExp / PtgTbl: handled by the caller
      case 0x12: { const o = pop(); push('+' + wrap(o, P.neg), P.neg); break; }
      case 0x13: { const o = pop(); push('-' + wrap(o, P.neg), P.neg); break; }
      case 0x14: { const o = pop(); push(wrap(o, P.pct) + '%', P.pct); break; }
      case 0x15: { const o = pop(); push(`(${o.t})`); break; }
      case 0x16: push(''); break; // missing argument
      case 0x17: { // PtgStr: ShortXLUnicodeString
        need(2);
        const cch = b[p], high = b[p + 1] & 1;
        p += 2; need(cch * (high ? 2 : 1));
        let s = '';
        for (let j = 0; j < cch; j++) s += String.fromCharCode(high ? u16(b, p + 2 * j) : b[p + j]);
        p += cch * (high ? 2 : 1);
        push(`"${s.replace(/"/g, '""')}"`);
        break;
      }
      case 0x18: throw new Stop('token'); // natural language and other extended tokens
      case 0x19: { // PtgAttr
        need(3);
        const g = b[p], w = u16(b, p + 1);
        p += 3;
        if (g & 0x04) { need((w + 1) * 2); p += (w + 1) * 2; } // tAttrChoose: jump table
        if (g & 0x10) { const o = pop(); push(`SUM(${o.p === P.union ? `(${o.t})` : o.t})`); } // tAttrSum
        // tAttrSemi, tAttrIf, tAttrGoto, tAttrSpace, tAttrBaxcel: nothing to write (spaces are not kept)
        if (g & 0x20) throw new Stop('macro-function');
        break;
      }
      case 0x1c: need(1); push(ERRORS[b[p]] || '#N/A'); p += 1; break;
      case 0x1d: need(1); push(b[p] ? 'TRUE' : 'FALSE'); p += 1; break;
      case 0x1e: need(2); push(String(u16(b, p))); p += 2; break;
      case 0x1f: { need(8); const v = f64(b, p); p += 8; if (!Number.isFinite(v)) throw new Stop('damaged'); push(numText(v)); break; }
      default: {
        if (ptg < 0x20 || ptg > 0x7f) throw new Stop('token');
        const base = (ptg & 0x1f) | 0x20; // the token with its class bits taken off
        switch (base) {
          case 0x20: { // PtgArray: the values are in RgbExtra
            need(7); p += 7;
            const r = readArray(extra, x); x = r.end;
            push(r.text);
            break;
          }
          case 0x21: { need(2); const f = funcName(u16(b, p)); p += 2; if (f.n < 0) throw new Stop('damaged'); push(`${f.name}(${guard(f.name, args(f.n)).join(',')})`); break; }
          case 0x22: {
            need(3);
            const n = b[p] & 0x7f, tab = u16(b, p + 1);
            p += 3;
            if (tab & 0x8000) throw new Stop('macro-function');
            if ((tab & 0x7fff) === 255) { // user defined: the first argument is the function's name
              if (!n || st.length < n) throw new Stop('damaged');
              const head = st[st.length - n], known = head.fn;
              head.fn = false;
              const a = args(n);
              const name = a.shift();
              if (!known) {
                if (!/^[A-Za-z_\\][A-Za-z0-9_.]*$/.test(name)) throw new Stop('function');
                if (/^_xl[a-z]+\./i.test(name)) throw new Stop('newer-function');
                if (head.addin && ctx.copy && !TOOLPAK.has(name.toUpperCase())) throw new Stop('addin-function');
              }
              push(`${name}(${a.join(',')})`);
              break;
            }
            const f = funcName(tab & 0x7fff);
            push(`${f.name}(${guard(f.name, args(n)).join(',')})`);
            break;
          }
          case 0x23: { need(4); const s = ctx.name(u32(b, p)); p += 4; pushName(s); break; }
          case 0x24: case 0x2c: { need(4); const l = loc(u16(b, p), u16(b, p + 2), base === 0x2c && ctx.shared); p += 4; if (base === 0x2c && !ctx.shared) throw new Stop('damaged'); push(cellText(l)); break; }
          case 0x25: case 0x2d: {
            need(8);
            const rel = base === 0x2d;
            if (rel && !ctx.shared) throw new Stop('damaged');
            const a = loc(u16(b, p), u16(b, p + 4), rel), z = loc(u16(b, p + 2), u16(b, p + 6), rel);
            p += 8;
            push(areaText(a, z));
            break;
          }
          case 0x26: { need(6); p += 6; x = skipMem(extra, x); break; } // PtgMemArea: the sub-expression follows
          case 0x27: case 0x28: need(6); p += 6; break; // PtgMemErr, PtgMemNoMem
          case 0x29: need(2); p += 2; break; // PtgMemFunc
          case 0x2a: need(4); p += 4; push('#REF!'); break;
          case 0x2b: need(8); p += 8; push('#REF!'); break;
          case 0x39: { need(6); const s = ctx.nameX(u16(b, p), u32(b, p + 2)); p += 6; pushName(s); break; }
          case 0x3a: { need(6); const pre = prefix3d(u16(b, p)); const l = loc(u16(b, p + 2), u16(b, p + 4), ctx.shared); p += 6; push(pre === null ? '#REF!' : pre + cellText(l)); break; }
          case 0x3b: {
            need(10);
            const pre = prefix3d(u16(b, p));
            const a = loc(u16(b, p + 2), u16(b, p + 6), ctx.shared), z = loc(u16(b, p + 4), u16(b, p + 8), ctx.shared);
            p += 10;
            push(pre === null ? '#REF!' : pre + areaText(a, z));
            break;
          }
          case 0x3c: { need(6); const pre = prefix3d(u16(b, p)); p += 6; push(pre === null ? '#REF!' : pre + '#REF!'); break; }
          case 0x3d: { need(10); const pre = prefix3d(u16(b, p)); p += 10; push(pre === null ? '#REF!' : pre + '#REF!'); break; }
          default: throw new Stop('token');
        }
      }
    }
  }
  if (st.length !== 1) throw new Stop('damaged');
  return value(st[0]).t;
}

// a number as a formula writes it: the shortest text that reads back as the same double, with E for the exponent
export function numText(v) {
  let s = String(v);
  if (/e/.test(s)) s = s.replace('e', 'E');
  return s;
}

// PtgExtraArray at `x` in RgbExtra: { text: '{1,2;"a",TRUE}', end }
function readArray(e, x) {
  if (x + 3 > e.length) throw new Stop('damaged');
  const cols = e[x] + 1, rows = u16(e, x + 1) + 1;
  x += 3;
  const out = [];
  for (let r = 0; r < rows; r++) {
    const line = [];
    for (let c = 0; c < cols; c++) {
      if (x >= e.length) throw new Stop('damaged');
      const t = e[x];
      if (t === 0x02) { // SerStr: XLUnicodeString
        if (x + 4 > e.length) throw new Stop('damaged');
        const cch = u16(e, x + 1), high = e[x + 3] & 1;
        let q = x + 4, s = '';
        if (q + cch * (high ? 2 : 1) > e.length) throw new Stop('damaged');
        for (let j = 0; j < cch; j++) { s += String.fromCharCode(high ? u16(e, q) : e[q]); q += high ? 2 : 1; }
        line.push(`"${s.replace(/"/g, '""')}"`);
        x = q;
        continue;
      }
      if (x + 9 > e.length) throw new Stop('damaged');
      if (t === 0x01) { const v = f64(e, x + 1); if (!Number.isFinite(v)) throw new Stop('damaged'); line.push(numText(v)); }
      else if (t === 0x04) line.push(e[x + 1] ? 'TRUE' : 'FALSE');
      else if (t === 0x10) line.push(ERRORS[e[x + 1]] || '#N/A');
      else if (t === 0x00) line.push('');
      else throw new Stop('damaged');
      x += 9;
    }
    out.push(line.join(','));
  }
  return { text: `{${out.join(';')}}`, end: x };
}

// PtgExtraMem in RgbExtra: count, then that many Ref8U
function skipMem(e, x) {
  if (x + 2 > e.length) return x; // some writers leave it out; nothing after it can be read then, and arrays are rare
  return x + 2 + u16(e, x) * 8;
}

export { u16, i16, u32, f64 };
