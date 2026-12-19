// List Conditional Formatting Rules in Excel: every conditional formatting rule of a workbook (.xlsx, .xlsm, .xltx,
// .xltm), sheet by sheet in the order Excel applies them (priority), with its range, its condition and its format, and
// which rules are one rule in pieces (or copies of one rule). Read only: the file is never changed. No DOM here: the
// worker (src/xlsx-cfrules-worker.js) and the Node tests (tests/xlsx-cfrules.mjs) both use it; the words are made by
// src/xlsx-cfrules-sheet.js.
//
// From ECMA-376 Part 1: 18.3.1.18 conditionalFormatting (sqref, pivot) and 18.3.1.10 cfRule (type, dxfId, priority,
// stopIfTrue, operator, text, timePeriod, rank, percent, bottom, aboveAverage, equalAverage, stdDev; formula,
// colorScale, dataBar, iconSet, cfvo) after the cells of a worksheet; 18.8.14 dxf in 18.8.15 dxfs of the styles part
// (font, fill, border, numFmt, alignment, protection: what a rule changes); 18.2.5 definedName (localSheetId); 18.2.19
// sheet (state). Microsoft's [MS-XLSX] 2.6.x for the x14:conditionalFormattings of a worksheet's extLst (ext uri
// {78C0D931-6437-407D-A8EE-F0AAD7539E65}: x14:cfRule with or without a priority, xm:sqref, xm:f, x14:dxf) and for the
// x14:id in a cfRule's own extLst (ext uri {B025F937-C7B1-47D3-B67F-A62EFF666E3E}) that pairs a data bar with its x14
// settings. The ZIP and XML readers are the site's own (src/sheet-read/zip.js, xml.js), and every part goes through
// gtGuard() (src/xlsx-validation.js) before the XML reader. A worksheet is read once, as a stream, never as a tree.
//
//   readRules(input, { limits, onProgress, onRows, rowsLeft, charsLeft }) -> { error } or the result below
//   formulaKey(formula, r1, c1, nameRel) -> { text, rel, why }   a formula with each reference written as an offset
//
// A row (one rule): { n, sheet, state, from: main | x14, priority (a number or null), range, ranges, type (as the file
//   writes it, or null), op, text, period, rank, percent, bottom, above, equal, stdDev, stop, pivot, f: [formula…],
//   inner (the color scale, data bar or icon set as a tree, or null), fmt: { kind: dxf | none | missing | unread, tree },
//   group: null or { id, kind: duplicate | split | mixed, k, of }, share: '' or the first other rule over its cells,
//   flags: [[code, …]] }   a tree: { n: name, a: { attributes }, k: [children], t: text }
//
// One rule, two rules: rules of one sheet are one rule in pieces (or copies) when all of these hold (the spec of
// 2026-12-18, §3): the same place (main or x14); the same type, operator, text, time period, rank, percent, bottom,
// above, equal and standard deviations, and the same Stop If True; the same color scale, data bar or icon set; the same
// format by what it holds (its parts in any order, under any dxf number); and formulas that are the same once each
// reference is written as an offset from the first cell of the rule's range (Microsoft: "cell references are relative
// to the top-left most cell in the Applies to range"; a $ part stays as it is). Never compared: a PivotTable rule; a
// format not found or not read; a formula or range cut at the length kept; a formula with INDIRECT, OFFSET, CELL or
// INFO (their reference is made from text), a table reference or @ ([ or @), # (a spill or error); a name whose range
// has no $ (it moves with the cell that uses it); a relative reference in a rule over several areas (the cell it counts
// from is not certain). A rule worked out over its own range (color scale, data bar, icon set, top/bottom, average,
// unique, duplicate) is one rule with another only over the same cells. The key is a Map key, so grouping costs time in
// step with the rules.

import { ReadError, byteSource, openZip, entryChunks, entryBytes, ZIP_LIMITS } from './sheet-read/zip.js';
import { XmlTokenizer, textDecoderFor, unescapeX, XML_LIMITS } from './sheet-read/xml.js';
import { LIMITS as SHEET_LIMITS } from './sheet-read/xlsx.js';
import { gtGuard, area } from './xlsx-validation.js';
import { tally } from './heavy.js';
const TAG_LIMIT = XML_LIMITS.tag; // the longest tag the shared XML reader takes

// The limits of one file. bytes: the file (set, not measured); entries: ZIP entries (the shared reader's); unpacked: the
// parts this page reads in one file together, added up from the ZIP before a sheet is read; sheet: one worksheet part,
// read as a stream; part: any other part, read whole (workbook, styles); rows: rules kept for the list of one run (the
// page gives what is left; rules past it are counted, not kept, not grouped); chars: characters kept in the rules of one
// run; text: characters kept of one formula or range (Excel's limit for a cell); dxfs: formats of the styles part kept
// (past them a rule's format is "not read"); nodes: elements kept of one rule's color scale, data bar, icon set or x14
// format; overlap: ranges of one file compared with each other for cells two rules share; gts: > characters inside the
// quoted attribute values of one tag (more is refused: src/xlsx-validation.js gtGuard); tag: characters of one tag of a
// worksheet (a rule over very many ranges writes them all in its sqref attribute; the shared XML reader's own limit,
// 64 KiB, holds for the other parts). Names are followed through at most NAME_DEPTH other names.
// Measured: research/list-conditional-formatting-rules-in-excel/limits.csv.
export const LIMITS = {
  bytes: 2000000000,
  entries: ZIP_LIMITS.entries,
  unpacked: 2 * 1024 * 1024 * 1024,
  sheet: 2 * 1024 * 1024 * 1024,
  part: 64 * 1024 * 1024,
  rows: 100000,
  chars: 64 * 1024 * 1024,
  text: 32767,
  dxfs: 200000,
  nodes: 256,
  overlap: 10000,
  gts: 16,
  tag: 4 * 1024 * 1024,
};

const NAME_DEPTH = 32;
const X14_SHEET = '{78C0D931-6437-407D-A8EE-F0AAD7539E65}';
// worked out over the rule's whole range: the same settings over other cells are another rule
export const RANGE_TYPES = new Set(['colorScale', 'dataBar', 'iconSet', 'top10', 'aboveAverage', 'uniqueValues', 'duplicateValues']);
export const KNOWN_TYPES = new Set(['expression', 'cellIs', 'colorScale', 'dataBar', 'iconSet', 'top10', 'uniqueValues', 'duplicateValues', 'containsText', 'notContainsText', 'beginsWith', 'endsWith', 'containsBlanks', 'notContainsBlanks', 'containsErrors', 'notContainsErrors', 'timePeriod', 'aboveAverage']);
export const OPERATORS = new Set(['lessThan', 'lessThanOrEqual', 'equal', 'notEqual', 'greaterThanOrEqual', 'greaterThan', 'between', 'notBetween', 'containsText', 'notContains', 'beginsWith', 'endsWith']);
const BOOL = (v) => v === '1' || v === 'true';
const cut = (s, n) => { if (s.length <= n) return s; let m = n; const c = s.charCodeAt(m - 1); if (c >= 0xd800 && c <= 0xdbff) m--; return s.slice(0, m); };
const lower = (s) => s.toLowerCase();

// ---------- a formula as offsets ----------
// One pass over the formula: text in "…" and a sheet name in '…' are kept as they are; outside them, at a place not
// after a letter, digit, _, . or $, a whole-column range (A:C, $A:$C), a cell (A1, $A$1) or a whole-row range (1:3), not
// followed by a letter, digit, _, (, . or !, is a reference; each relative part is written as its distance from (r1, c1),
// the rule's first cell (from 0), and an absolute part as it is. A word that is not a reference is a function (followed
// by "(") or a name: nameRel(word) gives '' when the name leads to absolute references only, or why the formula is not
// compared ('name-rel': it leads to a relative reference; 'name-unsure': it could not be followed to its end).
// -> { text, rel: a relative part was seen, why: '' or why the formula is not compared }
const REF = /(\$?)([A-Za-z]{1,3}):(\$?)([A-Za-z]{1,3})(?![A-Za-z0-9_(.!])|(\$?)([A-Za-z]{1,3})(\$?)([0-9]{1,7})(?![A-Za-z0-9_(.!])|(\$?)([0-9]{1,7}):(\$?)([0-9]{1,7})(?![A-Za-z0-9_(.!:])/y;
const WORD = /[A-Za-z_\\¡-￿][A-Za-z0-9_.\\?¡-￿]*/y;
const TEXT_REF = new Set(['INDIRECT', 'OFFSET', 'CELL', 'INFO']);
const colNum = (s) => { let c = 0; for (let i = 0; i < s.length; i++) c = c * 26 + (s.charCodeAt(i) | 32) - 96; return c - 1; };
const isWordChar = (c) => (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95 || c === 46 || c === 36;
// the sheet's name before the ! at f[bang]: 'a ''quoted'' name' or a plain one ('' when there is none)
function sheetBefore(f, bang) {
  let j = bang - 1;
  if (f.charCodeAt(j) === 39) {
    let t = '';
    for (j--; j >= 0; j--) {
      if (f.charCodeAt(j) === 39) { if (j && f.charCodeAt(j - 1) === 39) { t = "'" + t; j--; continue; } break; }
      t = f[j] + t;
    }
    return t;
  }
  const e = j + 1;
  while (j >= 0 && (isWordChar(f.charCodeAt(j)) || f.charCodeAt(j) > 160) && f.charCodeAt(j) !== 36) j--;
  return f.slice(j + 1, e);
}
export function formulaKey(f, r1, c1, nameRel = () => '') {
  const out = [];
  let rel = false, why = '', i = 0, from = 0;
  const n = f.length;
  const col = (d, c) => (d ? 'C' + (colNum(c) + 1) : 'C[' + (colNum(c) - c1) + ']');
  const row = (d, r) => (d ? 'R' + Number(r) : 'R[' + (Number(r) - 1 - r1) + ']');
  while (i < n) {
    const c = f.charCodeAt(i);
    if (c === 34 || c === 39) { // "text" or 'sheet name': to the closing quote, a doubled quote inside
      let j = i + 1;
      for (; j < n; j++) if (f.charCodeAt(j) === c) { if (f.charCodeAt(j + 1) === c) j++; else break; }
      i = Math.min(n, j + 1);
      continue;
    }
    if (c === 91 || c === 64 || c === 35) { if (!why) why = c === 35 ? 'hash' : 'table'; i++; continue; } // [ @ #
    const prev = i ? f.charCodeAt(i - 1) : 0;
    if (i && isWordChar(prev)) { i++; continue; }
    REF.lastIndex = i;
    const m = REF.exec(f);
    if (m && !(m[9] !== undefined && i && prev === 58)) {
      let t;
      if (m[2] !== undefined) { if (!m[1] || !m[3]) rel = true; t = col(m[1], m[2]) + ':' + col(m[3], m[4]); }
      else if (m[6] !== undefined) { if (!m[5] || !m[7]) rel = true; t = row(m[7], m[8]) + col(m[5], m[6]); }
      else { if (!m[9] || !m[11]) rel = true; t = row(m[9], m[10]) + ':' + row(m[11], m[12]); }
      out.push(f.slice(from, i), t);
      i = from = REF.lastIndex;
      continue;
    }
    WORD.lastIndex = i;
    const w = WORD.exec(f);
    if (w) {
      const end = WORD.lastIndex;
      let k = end;
      while (k < n && f.charCodeAt(k) === 32) k++;
      const next = f.charCodeAt(k);
      if (next === 40) { if (TEXT_REF.has(w[0].toUpperCase()) && !why) why = 'text-ref'; }
      else if (next !== 33 && !why) { const nr = nameRel(w[0], prev === 33 ? sheetBefore(f, i - 1) : null); if (nr) why = nr === true ? 'name-rel' : nr; }
      i = end;
      continue;
    }
    i++;
  }
  out.push(f.slice(from));
  return { text: out.join(''), rel, why };
}

// a tree as text: its name, attributes in name order, text, and children in the order of the file (ordered) or in
// name order (a format: Excel may write its parts in another order)
function treeText(t, ordered) {
  if (!t) return '';
  const a = Object.keys(t.a).sort().map((k) => k + '=' + t.a[k]).join(',');
  const kids = t.k.map((x) => treeText(x, ordered));
  if (!ordered) kids.sort();
  return `${t.n}[${a}]{${t.t || ''}}(${kids.join(';')})`;
}
// a color of the tree given as a theme or palette number (not as a red-green-blue value)
const COLOR_TAGS = new Set(['color', 'fgColor', 'bgColor', 'negativeFillColor', 'negativeBorderColor', 'borderColor', 'axisColor', 'barAxisColor']);
function namedColor(t) {
  if (!t) return false;
  if (COLOR_TAGS.has(t.n) && t.a.rgb === undefined && (t.a.theme !== undefined || t.a.indexed !== undefined)) return true;
  return t.k.some(namedColor);
}

// ---------- the reading ----------
export async function readRules(input, { limits = LIMITS, onProgress = null, onRows = null, rowsLeft = limits.rows, charsLeft = limits.chars } = {}) {
  const L = { ...LIMITS, ...limits };
  let src;
  try { src = byteSource(input); } catch { return { error: { code: 'unreadable' } }; }
  if (!src.size) return { error: { code: 'empty' } };
  if (src.size > L.bytes) return { error: { code: 'too-big', limit: L.bytes } };
  let head;
  try { head = await src.read(0, Math.min(src.size, 512)); } catch { return { error: { code: 'unreadable' } }; }
  if (head[0] === 0xd0 && head[1] === 0xcf && head[2] === 0x11 && head[3] === 0xe0) return compound(src);
  if (!(head[0] === 0x50 && head[1] === 0x4b && (head[2] === 3 || head[2] === 5 || head[2] === 7))) {
    const t = new TextDecoder().decode(head).replace(/^﻿/, '').trimStart().toLowerCase();
    if (/^<\?xml/.test(t) && /urn:schemas-microsoft-com:office:spreadsheet/.test(t)) return { error: { code: 'xml2003' } };
    if (/^<(!doctype html|html|table|meta)/.test(t)) return { error: { code: 'html' } };
    return { error: { code: 'not-zip' } };
  }
  const r = new Reader(src, L, onProgress, onRows, rowsLeft, charsLeft);
  try {
    await r.run();
  } catch (e) {
    if (e && e.name === 'LimitError') return { error: { code: e.code, limit: e.info.limit, got: e.info.got } };
    if (e instanceof ReadError) {
      const why = String(e.why || '');
      if (e.code === 'too-big' && /entries in the ZIP/.test(why)) return { error: { code: 'entries', limit: L.entries } };
      if (e.code === 'too-big' && why === 'sheet') return { error: { code: 'sheet-big', limit: L.sheet } };
      if (e.code === 'too-big' && why === 'sheets') return { error: { code: 'sheets', limit: SHEET_LIMITS.sheets } };
      if (e.code === 'too-big' && why === 'gts') return { error: { code: 'gts', limit: L.gts } };
      const over = /expands to \d+ bytes \(limit (\d+)\)/.exec(why);
      if (e.code === 'too-big' && over && Number(over[1]) === L.sheet && L.sheet !== L.part) return { error: { code: 'sheet-big', limit: L.sheet } };
      if (e.code === 'too-big' && (why === 'part' || over)) return { error: { code: 'part-big', limit: L.part } };
      if (e.code === 'unsupported' && why === 'xlsb') return { error: { code: 'xlsb' } };
      if (e.code === 'unsupported' && why === 'ods') return { error: { code: 'ods' } };
      if (e.code === 'not-a-spreadsheet') return { error: { code: why === 'docx' ? 'docx' : 'no-workbook', detail: why } };
      if (e.code === 'encrypted') return { error: { code: 'zip-encrypted' } };
      // a tag past the shared XML reader's length: said as what it is, with the limit, not as a damaged file
      if (e.code === 'damaged' && /^sheet: XML: tag too long( or not closed)?$/.test(why)) return { error: { code: 'tag', limit: L.tag } };
      if (e.code === 'damaged' && /^XML: tag too long( or not closed)?$/.test(why)) return { error: { code: 'tag', limit: TAG_LIMIT } };
      if (e.code === 'too-big' && /^(sheet: )?XML: nested too deep$/.test(why)) return { error: { code: 'deep', limit: XML_LIMITS.depth } };
      if (e.code === 'damaged' && /^(sheet: )?XML: document type declarations are not read$/.test(why)) return { error: { code: 'doctype' } };
      return { error: { code: 'damaged', detail: why } };
    }
    return { error: { code: 'damaged', detail: String(e && e.message || e) } };
  }
  return r.result();
}

// A compound file: a workbook protected with a password to open ([MS-OFFCRYPTO] 2.3.4: EncryptionInfo and
// EncryptedPackage streams), an .xls of Excel 97 to 2003, or another kind of compound file.
async function compound(src) {
  try {
    const { openCfb } = await import('./sheet-read/cfb.js');
    const cfb = await openCfb(src, {});
    const names = new Set(cfb.streams.keys());
    if (names.has('encryptioninfo') && names.has('encryptedpackage')) return { error: { code: 'encrypted' } };
    if ([...names].some((n) => n.startsWith('\u0006dataspaces/'))) return { error: { code: 'encrypted' } };
    if (names.has('workbook') || names.has('book')) return { error: { code: 'xls' } };
    return { error: { code: 'not-zip' } };
  } catch (e) {
    if (e instanceof ReadError && e.code === 'too-big') return { error: { code: 'xls' } };
    return { error: { code: 'damaged', detail: String(e && e.message || e) } };
  }
}

// What the reader counts in one file (each said on the page: src/xlsx-cfrules-sheet.js NOTES, and the summary line).
// rules: rules found (kept or not; a rule of the extension list with a priority is one, the x14 settings of a data bar
// are not); over: rules past the rules kept, counted only (not listed, not grouped); overChars: rules past the
// characters kept, counted only; x14: rules kept in a sheet's extension list with a priority of their own; x14Ext: x14
// settings of a data bar of the main list (counted with it); x14Ignored: rules of the extension list with no priority
// and no main rule to go with them (Excel shows nothing for them); hiddenRules: rules on hidden or very hidden sheets;
// pivot: PivotTable rules; groups: rules in pieces or copies (sets of rules found to be one); grouped: rules in a group;
// stop: rules with Stop If True; noPriority: rules with no priority (listed after the others); priorityRepeat: rules
// whose priority another rule of the sheet has too (listed in the order of the file); unknownType, unknownOp: a type or
// an operator this page does not know; noFormat: rules that store no format; formatMissing: rules whose format number
// is not in the workbook; dxfsOver: rules whose format is past the formats this page keeps; themeColors: rules with a
// color given as a theme or palette number; bigParts: rules whose color scale, data bar, icon set or format holds more
// than LIMITS.nodes elements (not read, not compared); textFormula: text rules whose stored formula does not hold their text;
// notCompared: rules not compared with others for being one rule (the reasons above); cut: formulas or ranges longer
// than LIMITS.text; overlaps: rules that share cells with another rule of the sheet; overlapUnchecked: sheets not
// compared for cells two rules share, past LIMITS.overlap ranges; unreadSheets: sheets listed with no part or a part of
// a kind not read; chartSheets: chart sheets.
export const newCounts = () => ({ rules: 0, over: 0, overChars: 0, x14: 0, x14Ext: 0, x14Ignored: 0, hiddenRules: 0, pivot: 0, groups: 0, grouped: 0, stop: 0, noPriority: 0, priorityRepeat: 0, unknownType: 0, unknownOp: 0, noFormat: 0, formatMissing: 0, dxfsOver: 0, bigParts: 0, themeColors: 0, textFormula: 0, notCompared: 0, cut: 0, overlaps: 0, overlapUnchecked: 0, unreadSheets: 0, chartSheets: 0 });

// an XML error of a worksheet, marked as one (its tag limit is the sheet's)
const sheetError = (e) => (e instanceof ReadError && /^XML: /.test(String(e.why || '')) ? new ReadError(e.code, 'sheet: ' + e.why) : e);
const relsOf = (part) => { const i = part.lastIndexOf('/'); return `${part.slice(0, i + 1)}_rels/${part.slice(i + 1)}.rels`; };
const idOf = (a) => { for (const k in a) if (/^[^:]+:id$/.test(k)) return a[k]; return undefined; };
function partPath(base, target) {
  if (!target) return null;
  target = target.replace(/\\/g, '/');
  if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target[0] === '#') return null;
  const parts = target[0] === '/' ? target.slice(1).split('/') : base.split('/').slice(0, -1).concat(target.split('/'));
  const out = [];
  for (const p of parts) { if (p === '..') out.pop(); else if (p && p !== '.') out.push(p); }
  return out.join('/');
}
const CT_MAIN = {
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml': 'xlsx',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.template.main+xml': 'xltx',
  'application/vnd.ms-excel.sheet.macroEnabled.main+xml': 'xlsm',
  'application/vnd.ms-excel.template.macroEnabled.main+xml': 'xltm',
};
// the id that pairs a data bar with its x14 settings, in one form (Excel writes it in braces; capitals do not matter)
// the settings of an x14 rule with no priority, as text (its attributes but id, its data bar or other settings in the
// order of the file, its format, its formulas)
const extText = (r) => [Object.keys(r.a).filter((k) => k !== 'id' && k !== 'priority').sort().map((k) => k + '=' + r.a[k]).join(','), treeText(r.inner, true), treeText(r.dxf, false), r.f.join('\u0003')].join('\u0001');
const gid = (s) => lower(String(s || '').trim().replace(/^\{|\}$/g, ''));

// a tree made from the elements of the tokenizer, at most `max` elements (more: big)
class Tree {
  constructor(max, textMax) { this.max = max; this.textMax = textMax; this.stack = []; this.root = null; this.count = 0; this.big = false; }
  open(n, a) {
    const top = this.stack.length ? this.stack[this.stack.length - 1] : undefined;
    if (top === null) { this.stack.push(null); return; } // inside an element past the most kept
    if (++this.count > this.max) { this.big = true; this.stack.push(null); return; }
    const node = { n, a: {}, k: [], t: '' };
    for (const k in a) if (!/^xmlns(:|$)/.test(k)) node.a[k.replace(/^[^:]+:/, '')] = unescapeX(a[k]);
    if (top) top.k.push(node); else this.root = node;
    this.stack.push(node);
  }
  close() { this.stack.pop(); return this.stack.length === 0; }
  text(t) { const top = this.stack[this.stack.length - 1]; if (top && top.t.length < this.textMax) top.t += t.slice(0, this.textMax - top.t.length); }
}

class Reader {
  constructor(src, L, onProgress, onRows, rowsLeft, charsLeft) {
    this.src = src; this.L = L; this.onProgress = onProgress; this.onRows = onRows;
    this.keep = Math.max(0, rowsLeft); this.keepChars = Math.max(0, charsLeft);
    this.rows = []; this.batch = [];
    this.counts = newCounts();
    this.overlapUsed = 0;
    this.groupNo = 0;
    this.done = 0; this.total = 0; this.part = 0; this.parts = 0;
    this.totals = tally({ unpacked: { limit: L.unpacked, code: 'unpacked' } });
    this.dxfs = [];
  }

  entry(path) { return path ? this.zip.entries.get(path.toLowerCase()) || null : null; }
  parse(bytes, handler) {
    const dec = textDecoderFor(bytes), guard = gtGuard(this.L.gts), t = new XmlTokenizer(handler);
    const step = 1 << 22;
    for (let o = 0; o < bytes.length; o += step) t.feed(guard(dec.decode(bytes.subarray(o, Math.min(bytes.length, o + step)), { stream: true })));
    t.feed(guard(dec.decode()));
    t.end();
  }
  async whole(path) {
    const e = this.entry(path);
    if (!e) return null;
    if (e.usize > this.L.part) throw new ReadError('too-big', 'part');
    return entryBytes(this.src, e, this.L.part, { ...ZIP_LIMITS, entries: this.L.entries });
  }
  async rels(part) {
    const out = new Map();
    const b = await this.whole(relsOf(part));
    if (b) this.parse(b, { open: (n, a) => { if (n === 'Relationship' && a.Id !== undefined) out.set(a.Id, { type: String(a.Type || '').replace(/^.*\//, ''), path: a.TargetMode === 'External' ? null : partPath(part, a.Target || '') }); }, close() {}, text() {} });
    return out;
  }
  step(n) {
    this.done += n;
    if (this.onProgress && this.planned) this.onProgress({ what: 'part', part: this.part, parts: this.parts, name: this.partName, done: Math.min(this.done, this.total), total: this.total });
  }
  begin(path) { this.part++; this.partName = path; }

  // ---------- the order of the work ----------
  async run() {
    this.zip = await openZip(this.src, { ...ZIP_LIMITS, entries: this.L.entries });
    const has = (n) => this.zip.entries.has(n.toLowerCase());
    if (has('xl/workbook.bin')) throw new ReadError('unsupported', 'xlsb');
    if (has('mimetype') || (has('content.xml') && has('META-INF/manifest.xml'))) throw new ReadError('unsupported', 'ods');
    if (has('word/document.xml')) throw new ReadError('not-a-spreadsheet', 'docx');
    const types = new Map();
    const ct = await this.whole('[Content_Types].xml');
    if (ct) this.parse(ct, { open: (n, a) => { if (n === 'Override' && a.PartName) types.set(lower(a.PartName.replace(/^\//, '')), a.ContentType || ''); }, close() {}, text() {} });
    const root = await this.rels('');
    const main = [...root.values()].find((r) => r.type === 'officeDocument' && r.path);
    const wbPath = main && this.entry(main.path) ? main.path : has('xl/workbook.xml') ? 'xl/workbook.xml' : null;
    if (!wbPath) throw new ReadError('not-a-spreadsheet', 'no workbook part');
    const wct = types.get(lower(wbPath)) || '';
    if (/sheet\.binary/i.test(wct) || /\.bin$/i.test(wbPath)) throw new ReadError('unsupported', 'xlsb');
    if (/wordprocessingml|presentationml/i.test(wct)) throw new ReadError('not-a-spreadsheet', 'docx');
    this.format = CT_MAIN[wct] || 'xlsx';
    this.wbRels = await this.rels(wbPath);
    await this.workbook(wbPath);

    // the plan: the workbook, the styles, and every worksheet once; all sizes from the ZIP, so the count of bytes has
    // its total before a sheet is read and does not change
    const plan = [];
    for (const [k, sh] of this.sheets.entries()) {
      if (sh.kind === 'chart') { this.counts.chartSheets++; continue; }
      if (sh.kind === 'missing' || sh.kind === 'other' || !sh.path) { this.counts.unreadSheets++; continue; }
      const e = this.entry(sh.path);
      if (!e) { this.counts.unreadSheets++; sh.kind = 'missing'; continue; }
      if (e.usize > this.L.sheet) throw new ReadError('too-big', 'sheet');
      this.totals.add('unpacked', e.usize, { part: sh.path });
      plan.push({ sh, k, path: sh.path, size: e.usize });
    }
    const st = [...this.wbRels.values()].find((r) => r.type === 'styles' && r.path);
    const stEntry = st ? this.entry(st.path) : null;
    const wbSize = this.entry(wbPath).usize;
    this.totals.add('unpacked', wbSize, { part: wbPath });
    if (stEntry) this.totals.add('unpacked', stEntry.usize, { part: st.path });
    this.total = plan.reduce((a, p) => a + p.size, 0) + wbSize + (stEntry ? stEntry.usize : 0);
    this.parts = plan.length + 1 + (stEntry ? 1 : 0);
    this.planned = true;
    if (this.onProgress) this.onProgress({ what: 'part', part: 0, parts: this.parts, name: '', done: 0, total: this.total });
    this.begin(wbPath); this.step(wbSize);
    if (stEntry) { this.begin(st.path); await this.styles(st.path); this.step(stEntry.usize); }
    for (const p of plan) {
      await this.sheetRules(p);
      this.flush();
    }
    this.flush();
  }

  // ---------- workbook.xml: the sheets and the names ----------
  async workbook(wbPath) {
    const b = await this.whole(wbPath);
    this.sheets = []; this.names = new Map(); this.nameMemo = new Map(); this.localNames = new Set(); this.extKeys = new Map();
    let name = null, text = [];
    this.parse(b, {
      open: (n, a) => {
        if (n === 'sheet') {
          if (this.sheets.length >= SHEET_LIMITS.sheets) throw new ReadError('too-big', 'sheets');
          const rel = this.wbRels.get(idOf(a));
          const kind = !rel || !rel.path ? 'missing' : rel.type === 'worksheet' ? 'worksheet' : rel.type === 'chartsheet' ? 'chart' : rel.type === 'dialogsheet' ? 'dialog' : /macrosheet/i.test(rel.type) ? 'macro' : 'other';
          this.sheets.push({ name: unescapeX(a.name || ''), state: a.state === 'hidden' || a.state === 'veryHidden' ? a.state : 'visible', kind, path: rel ? rel.path : null });
        } else if (n === 'definedName') { name = { name: a.name || '', local: a.localSheetId !== undefined && /^\d+$/.test(a.localSheetId) ? a.localSheetId : '*' }; text = []; }
      },
      close: (n) => {
        if (n === 'definedName' && name) {
          // a name whose range has a relative part moves with the cell that uses it; the first of two with the same
          // name and scope is used (Excel's names do not tell capitals from small letters)
          const key = name.local + '\u0000' + name.name.toUpperCase();
          if (!this.names.has(key)) this.names.set(key, { key, local: name.local, def: text.join(''), cut: text.length >= 4096 });
          if (name.local !== '*') this.localNames.add(name.name.toUpperCase());
          name = null;
        }
      },
      text: (t) => { if (name && text.length < 4096) text.push(t); },
    });
    if (!this.sheets.length) throw new ReadError('damaged', 'the workbook lists no sheets');
  }
  // whether a name used in sheet k (k: a sheet's number, or '*' inside a definition of a workbook's name) leads to a
  // relative reference. In a sheet: the sheet's own name first, then the workbook's. Written after a sheet's name
  // (Data!Qn, qual 'Data'): that sheet's own name, followed in that sheet; no such sheet or no such name there: not
  // followed. Inside a workbook name's definition: the workbook's name, and not followed when some sheet has its own
  // name of that name (which of the two is meant was not found in a primary source). A name in a sheet's name's
  // definition is followed in that sheet. Each name is followed once for the whole workbook (its result kept by name,
  // not by the sheet that uses it). -> '' (absolute references only, or no such name), 'name-rel', or 'name-unsure' (a
  // loop, more than NAME_DEPTH names, a definition not read whole, or one with INDIRECT, a table reference or the like)
  nameRel(k, word, qual = null, depth = 0, seen = new Set()) {
    const up = word.toUpperCase();
    let d;
    if (qual !== null) {
      const q = qual.toUpperCase(), at = this.sheets.findIndex((s) => s.name.toUpperCase() === q);
      d = at < 0 ? null : this.names.get(at + '\u0000' + up);
      if (!d) return 'name-unsure';
    } else if (k === '*') {
      if (this.localNames.has(up)) return 'name-unsure';
      d = this.names.get('*\u0000' + up);
    } else d = this.names.get(k + '\u0000' + up) || this.names.get('*\u0000' + up);
    if (!d) return '';
    const memo = d.key;
    if (this.nameMemo.has(memo)) return this.nameMemo.get(memo);
    if (seen.has(memo) || depth >= NAME_DEPTH || d.cut) return 'name-unsure';
    seen.add(memo);
    const x = formulaKey(d.def, 0, 0, (w, q) => this.nameRel(d.local, w, q, depth + 1, seen));
    seen.delete(memo);
    const out = x.why === 'name-rel' || x.why === 'name-unsure' ? x.why : x.why ? 'name-unsure' : x.rel ? 'name-rel' : '';
    this.nameMemo.set(memo, out);
    return out;
  }

  // ---------- styles: the formats rules use (dxfs) ----------
  async styles(path) {
    const b = await this.whole(path);
    if (!b) return;
    let depth = 0, inDxfs = false, tree = null;
    this.parse(b, {
      open: (n, a, empty) => {
        depth++;
        if (n === 'dxfs' && depth === 2) inDxfs = true;
        else if (inDxfs && n === 'dxf' && depth === 3 && !tree) {
          if (this.dxfs.length >= this.L.dxfs) { this.dxfsMore = true; return; }
          tree = new Tree(this.L.nodes, this.L.text);
        }
        if (tree) tree.open(n, a);
      },
      close: (n) => {
        if (tree && tree.close()) { this.dxfs.push(tree.big ? { big: true } : { tree: tree.root }); tree = null; }
        if (n === 'dxfs' && depth === 2) inDxfs = false;
        depth--;
      },
      text: (t) => { if (tree) tree.text(t); },
    });
  }

  // ---------- a worksheet's rules ----------
  async sheetRules(p) {
    const sh = p.sh, L = this.L;
    const held = [], byId = new Map(), allIds = new Set(), unpaired = [];
    let ext = 0, extUri = '', cf = null, rule = null, collect = null, tree = null, order = 0;
    const sq = (t) => {
      for (let i = 0; i < t.length; i++) { const w = t.charCodeAt(i) <= 32; if (!w && cf.sp) cf.ranges++; cf.sp = w; }
      if (cf.sqLen < L.text + 1) { const s = t.slice(0, L.text + 1 - cf.sqLen); cf.sq.push(s); cf.sqLen += s.length; }
    };
    const h = {
      open: (n, a) => {
        if (tree) { tree.t.open(n, a); return; }
        if (n === 'ext') { if (++ext === 1) extUri = String(a.uri || '').toUpperCase(); return; }
        if (!rule) {
          if (n === 'conditionalFormatting' && !cf) {
            if (ext === 0) { cf = { from: 'main', sq: [], sqLen: 0, ranges: 0, sp: true, pivot: BOOL(a.pivot), rules: [] }; if (a.sqref !== undefined) sq(a.sqref); }
            else if (ext === 1 && extUri === X14_SHEET) cf = { from: 'x14', sq: [], sqLen: 0, ranges: 0, sp: true, pivot: BOOL(a.pivot), rules: [] };
          } else if (cf && n === 'cfRule') rule = { a, f: [], inner: null, dxf: null, big: false, bigDxf: false, id: cf.from === 'x14' ? a.id : undefined, ext, order: order++ };
          else if (cf && cf.from === 'x14' && n === 'sqref') collect = { k: 'sq' };
          return;
        }
        // inside a rule
        if (ext > rule.ext) { if (n === 'id') collect = { k: 'id', parts: [] }; return; } // its own extLst: the x14:id of a data bar
        if (n === 'colorScale' || n === 'dataBar' || n === 'iconSet') { tree = { k: 'inner', t: new Tree(L.nodes, L.text) }; tree.t.open(n, a); }
        else if (n === 'dxf' && cf.from === 'x14') { tree = { k: 'dxf', t: new Tree(L.nodes, L.text) }; tree.t.open(n, a); }
        else if (n === 'formula' || n === 'f') collect = { k: 'f', parts: [], len: 0 };
      },
      close: (n) => {
        if (tree) {
          if (tree.t.close()) { if (tree.t.big) rule[tree.k === 'dxf' ? 'bigDxf' : 'big'] = true; else rule[tree.k] = tree.t.root; tree = null; }
          return;
        }
        if (n === 'ext') { ext--; return; }
        if (collect) {
          if (collect.k === 'f' && (n === 'formula' || n === 'f')) { rule.f.push(collect.parts.join('')); collect = null; return; }
          if (collect.k === 'id' && n === 'id') { rule.id = collect.parts.join(''); collect = null; return; }
          if (collect.k === 'sq' && n === 'sqref') { collect = null; cf.sp = true; return; }
        }
        if (n === 'cfRule' && rule) { cf.rules.push(rule); rule = null; return; }
        if (n === 'conditionalFormatting' && cf && !rule) { this.closeCf(cf, sh, held, byId, allIds, unpaired); cf = null; }
      },
      text: (t) => {
        if (tree) { tree.t.text(t); return; }
        if (!collect) return;
        if (collect.k === 'sq') { sq(t); return; }
        if (collect.k === 'id') { collect.parts.push(t); return; }
        if (collect.len < L.text + 1) { const s = t.slice(0, L.text + 1 - collect.len); collect.parts.push(s); collect.len += s.length; }
      },
    };
    this.begin(p.path);
    await this.stream(p, h);
    // x14 settings with no priority: those of a data bar of the main list, or ignored
    // (their settings join the key of the rules they go with: two data bars that differ there are two rules)
    // (gathered by id first, and their key made once per id: the rules of that id point at the one key)
    const exts = new Map();
    for (const u of unpaired) {
      if (!allIds.has(u.id)) { this.counts.x14Ignored++; continue; }
      this.counts.x14Ext++;
      const e = exts.get(u.id);
      if (e) { e.texts.push(u.text); e.big ||= !!u.big; } else exts.set(u.id, { texts: [u.text], big: !!u.big });
    }
    for (const [id, e] of exts) {
      // (the key, which holds every setting of the id, stands as a short number in the rules' keys: a rule's key is
      // made for each rule, and the settings of one id can be as many as its rules)
      const text = e.texts.sort().join('\u0005');
      let key = this.extKeys.get(text);
      if (key === undefined) this.extKeys.set(text, (key = 'x' + this.extKeys.size));
      for (const r of byId.get(id) || []) {
        if (r.ext === undefined) r.flags.push(['x14ext']);
        r.ext = r.ext ? r.ext + '\u0006' + key : key;
        if (e.big) r.extBig = true;
      }
    }
    this.finish(held, p.k);
  }

  // the rules of one conditionalFormatting element, its range now known
  closeCf(cf, sh, held, byId, allIds, unpaired) {
    const L = this.L;
    let sqref = cf.sq.join('');
    const sqCut = sqref.length > L.text;
    if (sqCut) sqref = cut(sqref, L.text);
    // a range cut at the characters kept: the last area, cut inside, is left out; the areas listed are counted
    const areas = sqref.trim().split(/\s+/).filter(Boolean);
    if (sqCut && areas.length > 1) areas.pop();
    const range = areas.join(' ');
    for (const r of cf.rules) {
      const a = r.a;
      if (cf.from === 'main' && r.id !== undefined) allIds.add(gid(r.id));
      if (cf.from === 'x14' && a.priority === undefined) { unpaired.push({ id: gid(a.id), text: extText(r), big: r.big || r.bigDxf }); continue; }
      this.counts.rules++;
      if (held.length >= this.keep) { this.counts.over++; continue; }
      const flags = [];
      const pr = a.priority !== undefined && /^\s*-?\d+\s*$/.test(a.priority) ? Number(a.priority) : null;
      const type = a.type === undefined ? null : a.type;
      const f = r.f.map((x) => { if (x.length > L.text) { if (!flags.some((g) => g[0] === 'cut')) flags.push(['cut']); return cut(x, L.text); } return x; });
      if (sqCut) flags.push(['range-cut', areas.length, cf.ranges]);
      // the format: a color scale, data bar or icon set is its own; another rule's is a dxf of the styles part (a rule
      // of the extension list holds its own)
      let fmt;
      if (cf.from === 'x14') fmt = r.bigDxf ? { kind: 'big' } : r.dxf ? { kind: 'dxf', tree: r.dxf } : { kind: 'none' };
      else if (a.dxfId === undefined || a.dxfId === '') fmt = { kind: 'none' };
      else {
        const d = /^\d+$/.test(a.dxfId) ? Number(a.dxfId) : -1;
        const x = d >= 0 ? this.dxfs[d] : undefined;
        fmt = x ? (x.big ? { kind: 'big' } : { kind: 'dxf', tree: x.tree }) : d >= this.L.dxfs && this.dxfsMore ? { kind: 'unread' } : { kind: 'missing' };
      }
      const row = {
        n: 0, sheet: sh.name, state: sh.state, from: cf.from, priority: pr, range, ranges: cf.ranges, type,
        op: a.operator === undefined ? null : a.operator, text: a.text === undefined ? null : unescapeX(a.text), period: a.timePeriod === undefined ? null : a.timePeriod,
        rank: a.rank === undefined ? null : a.rank, percent: BOOL(a.percent), bottom: BOOL(a.bottom), above: !(a.aboveAverage === '0' || a.aboveAverage === 'false'),
        equal: BOOL(a.equalAverage), stdDev: a.stdDev === undefined ? null : a.stdDev, stop: BOOL(a.stopIfTrue), pivot: cf.pivot,
        f, inner: r.big ? null : r.inner, fmt, group: null, share: '', flags, order: r.order, big: r.big,
      };
      if (cf.from === 'main' && r.id !== undefined) { const g = gid(r.id); if (!byId.has(g)) byId.set(g, []); byId.get(g).push(row); }
      held.push(row);
    }
  }

  // a sheet's rules once it is read: put in Excel's order, numbered, grouped and given their notes
  finish(held, k) {
    const C = this.counts;
    held.sort((x, y) => (x.priority === null) - (y.priority === null) || (x.priority === null ? 0 : x.priority - y.priority) || x.order - y.order);
    const seen = new Map();
    for (const r of held) if (r.priority !== null) seen.set(r.priority, (seen.get(r.priority) || 0) + 1);
    // the characters kept: rules past them are counted only
    const kept = [];
    for (const r of held) {
      const chars = ruleChars(r);
      if (chars > this.keepChars) { C.overChars++; continue; }
      this.keepChars -= chars; this.keep--;
      kept.push(r);
    }
    kept.forEach((r, i) => { r.n = i + 1; });
    for (const r of kept) {
      if (r.from === 'x14') { r.flags.unshift(['x14']); C.x14++; }
      if (r.state !== 'visible') { r.flags.push(['hidden', r.state]); C.hiddenRules++; }
      if (r.pivot) { r.flags.push(['pivot']); C.pivot++; }
      if (r.stop) C.stop++;
      if (r.priority === null) { r.flags.push(['no-priority']); C.noPriority++; }
      else if (seen.get(r.priority) > 1) { r.flags.push(['priority-repeat', r.priority]); C.priorityRepeat++; }
      if (r.type === null || !KNOWN_TYPES.has(r.type)) { r.flags.push(['type']); C.unknownType++; }
      else if ((r.type === 'cellIs' && r.op !== null && !OPERATORS.has(r.op))) { r.flags.push(['op']); C.unknownOp++; }
      if (r.flags.some((g) => g[0] === 'cut' || g[0] === 'range-cut')) C.cut++;
      if (r.big || r.fmt.kind === 'big') { r.flags.push(['big']); C.bigParts++; }
      if (r.fmt.kind === 'missing' && !SCALE.has(r.type)) { r.flags.push(['format-missing']); C.formatMissing++; }
      else if (r.fmt.kind === 'unread' && !SCALE.has(r.type)) { r.flags.push(['format-unread']); C.dxfsOver++; }
      else if (r.fmt.kind === 'none' && !SCALE.has(r.type)) C.noFormat++;
      if (namedColor(SCALE.has(r.type) ? r.inner : r.fmt.tree)) { r.flags.push(['named-color']); C.themeColors++; }
      if (TEXT_TYPES.has(r.type) && r.text !== null && r.f.length && !r.f[0].includes('"' + r.text.replace(/"/g, '""') + '"')) { r.flags.push(['text-formula', r.text]); C.textFormula++; }
    }
    this.group(kept, k);
    this.overlaps(kept);
    for (const r of kept) this.add(r);
  }

  // ---------- one rule, two rules ----------
  group(rows, k) {
    const C = this.counts, keys = new Map(), raw = new Map();
    const nameRel = (w, q) => this.nameRel(k, w, q);
    for (const r of rows) {
      r.why = '';
      const as = r.range ? r.range.split(' ').map(area) : [];
      if (r.pivot) r.why = 'pivot';
      else if (r.big || r.fmt.kind === 'big' || r.extBig) r.why = 'big';
      else if (r.fmt.kind === 'missing' || r.fmt.kind === 'unread') r.why = 'format';
      else if (r.flags.some((g) => g[0] === 'cut' || g[0] === 'range-cut')) r.why = 'cut';
      else if (!as.length || as.some((a) => !a)) r.why = 'range';
      const parts = [r.from, r.type, r.op, r.text, r.period, r.rank, r.percent, r.bottom, r.above, r.equal, r.stdDev, r.stop, treeText(r.inner, true), r.fmt.kind === 'dxf' ? treeText(r.fmt.tree, false) : r.fmt.kind, r.ext || ''];
      const rawKey = parts.join('\u0001') + '\u0002' + r.f.join('\u0003');
      if (!raw.has(rawKey)) raw.set(rawKey, []);
      raw.get(rawKey).push(r);
      if (r.why) { C.notCompared++; continue; }
      const fs = [];
      for (const f of r.f) {
        const x = formulaKey(f, as[0].r1, as[0].c1, nameRel);
        if (x.why) { r.why = x.why; break; }
        if (x.rel && as.length > 1) { r.why = 'areas'; break; }
        fs.push(x.text);
      }
      if (r.why) { C.notCompared++; continue; }
      r.areas = as.map((a) => `${a.r1},${a.c1},${a.r2},${a.c2}`).sort().join(' ');
      let key = parts.join('\u0001') + '\u0002' + fs.join('\u0003');
      if (RANGE_TYPES.has(r.type)) key += '\u0004' + r.areas;
      const m = keys.get(key);
      if (m) m.push(r); else keys.set(key, [r]);
    }
    for (const m of keys.values()) {
      if (m.length < 2) continue;
      const id = ++this.groupNo;
      const distinct = new Set(m.map((r) => r.areas)).size;
      const kind = distinct === 1 ? 'duplicate' : distinct === m.length ? 'split' : 'mixed';
      m.forEach((r, i) => { r.group = { id, kind, k: i + 1, of: m.length }; });
      C.groups++; C.grouped += m.length;
    }
    // rules that read the same in the file but are not one rule: said with why, against the first such rule
    // (the first rule of the list in another group than r: the first of the list, or, when r is in its group, the first
    // in another group than the first; once over the list, not once for each rule)
    const gOf = (x) => (x.group ? x.group.id : x);
    for (const m of raw.values()) {
      if (m.length < 2) continue;
      const first = m[0], alt = m.find((x) => gOf(x) !== gOf(first));
      for (const r of m) {
        const other = gOf(first) !== gOf(r) ? first : alt;
        if (!other) continue;
        const why = r.why || other.why ? (r.why || other.why) : RANGE_TYPES.has(r.type) ? 'own-range' : 'moves';
        r.flags.push(['alike', other.n, why]);
      }
    }
    for (const r of rows) { delete r.areas; delete r.order; delete r.ext; delete r.extBig; }
  }

  // ---------- cells two rules of one sheet share ----------
  // Every range of the sheet's rules, sorted by first row; a range is compared with the ranges still open at its first
  // row. Two ranges of one rule, or of one group, are not compared. Past LIMITS.overlap ranges in the file: not
  // compared, counted.
  overlaps(rows) {
    const rects = [];
    for (let i = 0; i < rows.length; i++) {
      for (const t of rows[i].range.split(' ')) {
        if (!t) continue;
        if (this.overlapUsed + rects.length >= this.L.overlap) { if (rows.length > 1) this.counts.overlapUnchecked++; return; }
        const a = area(t);
        if (a) rects.push({ ...a, i, g: rows[i].group ? rows[i].group.id : -1 - i });
      }
    }
    this.overlapUsed += rects.length;
    rects.sort((x, y) => x.r1 - y.r1);
    let open = [];
    const hit = new Map();
    for (const x of rects) {
      if (open.length && open.some((o) => o.r2 < x.r1)) open = open.filter((o) => o.r2 >= x.r1);
      for (const o of open) {
        if (o.i === x.i || o.g === x.g || o.c2 < x.c1 || o.c1 > x.c2) continue;
        if (!hit.has(x.i)) hit.set(x.i, o.i);
        if (!hit.has(o.i)) hit.set(o.i, x.i);
      }
      open.push(x);
    }
    for (const [i, j] of hit) { rows[i].share = `rule ${rows[j].n} (${rows[j].range.split(' ')[0]}${rows[j].ranges > 1 ? ' …' : ''})`; this.counts.overlaps++; }
  }

  add(row) {
    if (this.onRows) { this.batch.push(row); if (this.batch.length >= 1000) this.flush(); } else this.rows.push(row);
  }
  flush() { if (this.onRows && this.batch.length) { this.onRows(this.batch); this.batch = []; } }

  // the bytes of a sheet through the guard and the tokenizer
  async stream(p, h) {
    const e = this.entry(p.path);
    let tok = null, dec = null, guard = null, k = 0;
    for await (const chunk of entryChunks(this.src, e, this.L.sheet, { ...ZIP_LIMITS, entries: this.L.entries })) {
      if (!tok) { dec = textDecoderFor(chunk); tok = new XmlTokenizer(h, { ...XML_LIMITS, tag: this.L.tag }); guard = gtGuard(this.L.gts); }
      try { tok.feed(guard(dec.decode(chunk, { stream: true }))); } catch (err) { throw sheetError(err); }
      this.step(chunk.length);
      if ((++k & 7) === 0) this.flush();
    }
    if (!tok) throw new ReadError('damaged', `${p.path} is empty`);
    try { tok.feed(guard(dec.decode())); tok.end(); } catch (err) { throw sheetError(err); }
  }

  result() {
    return {
      format: this.format,
      sheets: (this.sheets || []).map((s) => ({ name: s.name, kind: s.kind, state: s.state })),
      rows: this.onRows ? null : this.rows,
      counts: this.counts,
      parts: this.parts,
      bytes: this.total,
    };
  }
}
const SCALE = new Set(['colorScale', 'dataBar', 'iconSet']);
const TEXT_TYPES = new Set(['containsText', 'notContainsText', 'beginsWith', 'endsWith']);

// the characters a kept rule holds (the worker counts what the page still keeps with it)
export const ruleChars = (r) => r.range.length + r.f.reduce((a, f) => a + f.length, 0) + (r.text ? r.text.length : 0) + 64;
