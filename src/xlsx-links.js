// Find External Links in Excel: where a workbook (.xlsx, .xlsm, .xltx, .xltm) points at other files. Read only: the
// file is never changed. No DOM here: the worker (src/xlsx-links-worker.js) and the Node tests (tests/xlsx-links.mjs)
// both use it.
//
// From ECMA-376 Part 1 (SpreadsheetML: 18.2 workbook, 18.3 worksheets, 18.5 tables, 18.10 pivot tables, 18.13
// connections, 18.14 external links, 18.17 formulas; DrawingML charts 21.2 and spreadsheet drawings 20.5) and Part 2
// (packages and relationships), with Microsoft's extension parts [MS-XLSX] for the x14 data validations, conditional
// formats, sparklines and form control properties. The ZIP and XML readers are the site's own (src/sheet-read/zip.js
// and xml.js: sizes and CRC checked, no document type declaration, no entity but the five predefined ones). Parts are
// read one after the other; a worksheet is read as a stream, never as a tree.
//
//   findLinks(input, { limits, onProgress, onRows, rowsLeft }) -> { error } or the result below
//   refsIn(formula) -> [{ index } | { book, path }]   the references to other workbooks in a formula as stored
//
// A row (one place that points at one file): { t: target id, kind, sheet, place, text, flags: [] }
//   kind  cell, name, validation, format, sparkline, chart, shape, control, object, table, pivot, connection, query,
//         hyperlink, other (a formula of another place in a worksheet)
// A target (one file or address the workbook names): { id, type: book | dde | ole | conn | file | unknown, target,
//   index (its number in the workbook's list of linked files), listed (in that list), uses }

import { ReadError, byteSource, openZip, entryChunks, entryBytes, ZIP_LIMITS } from './sheet-read/zip.js';
import { XmlTokenizer, parseXml, textDecoderFor, unescapeX } from './sheet-read/xml.js';
import { tally } from './heavy.js';
import { linkKind } from './safe-out.js';

// The limits of one file. bytes: the file (set, not measured); entries: ZIP entries (the shared reader's); unpacked:
// all parts this page reads in one file together, counted before any is read. Measured in Node 24 on this Mac
// (research/find-external-links-in-excel/limits.csv): 450 MB of parts in 8.6 s of processor time, 339 MiB at most, and
// (before the changes of the same day) 1,056 MB in 19.9 s, 480 MiB;
// 2 GiB, the same as one sheet, is then about 40 s (not measured at that size). sheet: one worksheet part (the shared
// reader's); part: any other part, read whole; rows: places kept for the list of one run (the page gives what is left;
// places past it are counted, not kept: 1,048,576 places kept took 265 MiB more than 200,000, same file); text:
// characters of a formula kept in a row; formula: characters of one formula looked at (set, not measured).
export const LIMITS = {
  bytes: 2000000000,
  entries: ZIP_LIMITS.entries,
  unpacked: 2 * 1024 * 1024 * 1024,
  sheet: 2 * 1024 * 1024 * 1024,
  part: 64 * 1024 * 1024,
  rows: 200000,
  text: 255,
  formula: 65536,
};

export const KINDS = ['cell', 'name', 'validation', 'format', 'sparkline', 'chart', 'shape', 'control', 'object', 'table', 'pivot', 'connection', 'query', 'hyperlink', 'other'];

const REL = (t) => String(t || '').replace(/^.*\//, '');
function partPath(base, target) {
  if (!target) return null;
  target = target.replace(/\\/g, '/');
  if (/^[a-z][a-z0-9+.-]*:/i.test(target)) return null;
  const parts = target[0] === '/' ? target.slice(1).split('/') : base.split('/').slice(0, -1).concat(target.split('/'));
  const out = [];
  for (const p of parts) { if (p === '..') out.pop(); else if (p && p !== '.') out.push(p); }
  return out.join('/');
}
const relsOf = (part) => { const i = part.lastIndexOf('/'); return `${part.slice(0, i + 1)}_rels/${part.slice(i + 1)}.rels`; };
const idOf = (a) => { for (const k in a) if (/^[^:]+:id$/.test(k)) return a[k]; return undefined; };
const colName = (c) => { let s = ''; for (c++; c > 0; c = Math.floor((c - 1) / 26)) s = String.fromCharCode(65 + ((c - 1) % 26)) + s; return s; };
const colOf = (ref) => { let c = 0, i = 0; for (; i < ref.length; i++) { const k = ref.charCodeAt(i) | 32; if (k < 97 || k > 122) break; c = c * 26 + k - 96; } return i > 0 && i <= 3 ? c - 1 : -1; };

// ---------- references in a formula ----------
// A formula as SpreadsheetML stores it names another workbook as [n] (n: its place in the workbook's list of linked
// files, from 1; [0] is the workbook itself), before a sheet name or before ! (a name of that workbook): [1]Sheet1!A1,
// '[1]My sheet'!A1, [1]!Total. Some writers put the file itself in its place: '[Book2.xlsx]Sheet1'!A1,
// 'C:\Reports\[Budget.xlsx]Annual'!C10 (Microsoft's own example), and a quoted name with a folder in it,
// 'C:\Reports\Budget.xlsx'!Total. Not references: text in double quotes ("[1]"), and the brackets of a table's columns
// (Table1[Amount], Table1[[#This Row],[Amount]], [@Amount]), which follow a name or open with # [ @.
// One pass over the characters: no backtracking, so a long formula costs its length.
const NAME_CH = (c) => (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95 || c === 46 || c === 92 || c === 63 || c >= 128;
function quotedRef(inner) {
  const a = inner.indexOf('[');
  if (a >= 0) {
    const b = inner.indexOf(']', a + 1);
    if (b > a) {
      const pre = inner.slice(0, a), book = inner.slice(a + 1, b);
      if (!pre && /^[0-9]+$/.test(book)) return { index: Number(book) };
      if (book) return { book, path: pre + book };
    }
    return null;
  }
  if (/[\\/]/.test(inner)) return { book: inner.replace(/^.*[\\/]/, ''), path: inner };
  return null;
}
export function refsIn(f) {
  const out = [];
  const n = f.length;
  let i = 0, afterName = false;
  while (i < n) {
    const c = f.charCodeAt(i);
    if (c === 34) { // "text": skipped ("" is a quote inside)
      i++;
      while (i < n) { if (f.charCodeAt(i) === 34) { if (f.charCodeAt(i + 1) === 34) { i += 2; continue; } break; } i++; }
      i++; afterName = false; continue;
    }
    if (c === 39) { // 'quoted name' ('' is a quote inside); a reference when ! follows
      let j = i + 1, s = '';
      let from = j;
      while (j < n) {
        if (f.charCodeAt(j) === 39) { if (f.charCodeAt(j + 1) === 39) { s += f.slice(from, j + 1); j += 2; from = j; continue; } break; }
        j++;
      }
      s += f.slice(from, j);
      i = j + 1;
      if (f.charCodeAt(i) === 33) { const r = quotedRef(s); if (r) out.push(r); }
      afterName = false; continue;
    }
    if (c === 91) { // [
      const next = f.charCodeAt(i + 1);
      if (afterName || next === 35 || next === 91 || next === 64) { // a table's columns: skip the brackets, nested
        let d = 0;
        while (i < n) {
          const k = f.charCodeAt(i);
          if (k === 39) { i += 2; continue; } // ' escapes the next character in a column name
          if (k === 91) d++;
          else if (k === 93) { d--; if (d === 0) { i++; break; } }
          i++;
        }
        afterName = true; continue;
      }
      const close = f.indexOf(']', i + 1);
      if (close < 0) break; // no ] after here: no reference after here either
      const inner = f.slice(i + 1, close);
      let j = close + 1;
      while (j < n && NAME_CH(f.charCodeAt(j))) j++;
      // (a 3-D reference: [1]Sheet1:Sheet3!A1)
      if (f.charCodeAt(j) === 58 && j + 1 < n && NAME_CH(f.charCodeAt(j + 1))) { j++; while (j < n && NAME_CH(f.charCodeAt(j))) j++; }
      if (f.charCodeAt(j) === 33 && inner && inner.indexOf('[') < 0) {
        if (/^[0-9]+$/.test(inner)) out.push({ index: Number(inner) });
        else out.push({ book: inner, path: inner });
      }
      i = j; afterName = false; continue;
    }
    afterName = NAME_CH(c) || c === 93;
    i++;
  }
  return out;
}

// ---------- the reading ----------
export async function findLinks(input, { limits = LIMITS, onProgress = null, onRows = null, rowsLeft = limits.rows } = {}) {
  const L = { ...LIMITS, ...limits };
  let src;
  try { src = byteSource(input); } catch { return { error: { code: 'unreadable' } }; }
  if (!src.size) return { error: { code: 'empty' } };
  if (src.size > L.bytes) return { error: { code: 'too-big', limit: L.bytes } };
  let head;
  try { head = await src.read(0, Math.min(src.size, 512)); } catch { return { error: { code: 'unreadable' } }; }
  if (head[0] === 0xd0 && head[1] === 0xcf && head[2] === 0x11 && head[3] === 0xe0) return compound(src);
  if (!(head[0] === 0x50 && head[1] === 0x4b && (head[2] === 3 || head[2] === 5 || head[2] === 7))) {
    const t = new TextDecoder().decode(head).replace(/^\ufeff/, '').trimStart().toLowerCase();
    if (/^<\?xml/.test(t) && /urn:schemas-microsoft-com:office:spreadsheet/.test(t)) return { error: { code: 'xml2003' } };
    if (/^<(!doctype html|html|table|meta)/.test(t)) return { error: { code: 'html' } };
    return { error: { code: 'not-zip' } };
  }
  const r = new Reader(src, L, onProgress, onRows, rowsLeft);
  try {
    await r.run();
  } catch (e) {
    if (e && e.name === 'LimitError') return { error: { code: e.code, limit: e.info.limit, got: e.info.got } };
    if (e instanceof ReadError) {
      if (e.code === 'too-big' && /entries in the ZIP/.test(e.why)) return { error: { code: 'entries', limit: L.entries } };
      if (e.code === 'too-big' && e.why === 'sheet') return { error: { code: 'sheet-big', limit: L.sheet } };
      if (e.code === 'too-big' && e.why === 'part') return { error: { code: 'part-big', limit: L.part } };
      if (e.code === 'too-big' && e.why === 'sheets') return { error: { code: 'sheets', limit: 4096 } };
      if (e.code === 'unsupported' && e.why === 'xlsb') return { error: { code: 'xlsb' } };
      if (e.code === 'unsupported' && e.why === 'ods') return { error: { code: 'ods' } };
      if (e.code === 'not-a-spreadsheet') return { error: { code: e.why === 'docx' ? 'docx' : 'no-workbook', detail: e.why } };
      if (e.code === 'encrypted') return { error: { code: 'zip-encrypted' } };
      return { error: { code: 'damaged', detail: e.why } };
    }
    return { error: { code: 'damaged', detail: String(e && e.message || e) } };
  }
  return r.result();
}

// A compound file: a workbook protected with a password to open (its package is encrypted in an EncryptionInfo and
// EncryptedPackage stream, [MS-OFFCRYPTO] 2.3.4), an .xls of Excel 97 to 2003, or another kind of compound file.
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

// What the reader counts in one file (the page says each: src/xlsx-links-sheet.js NOTES and the summary line).
// rows: places found (kept or not); over: places past the list's limit, counted only; broken: [n] not in the list of
// linked files; web: hyperlinks to web, mail and other addresses; missingParts: parts named but not in the file; cut:
// formulas cut in the list; longFormulas: formulas looked at only in part; hiddenNames: hidden names with a link;
// unreadSheets: sheets the workbook lists whose part it does not point at, or points at with a relationship of a kind
// this reader does not know (not looked at); noAddress: linked files of
// the list whose part does not say where the file is.
export const newCounts = () => ({ rows: 0, over: 0, broken: 0, web: 0, missingParts: 0, cut: 0, longFormulas: 0, hiddenNames: 0, unreadSheets: 0, noAddress: 0 });
// What the file holds that is not looked at, or only counted: VBA, a Data Model, slicers or timelines, VML drawings,
// pictures linked to files, hyperlinks on shapes.
export const newPresent = () => ({ macros: false, model: false, slicers: false, legacy: false, pictureLinks: 0, shapeLinks: 0 });

class Reader {
  constructor(src, L, onProgress, onRows, rowsLeft) {
    this.src = src; this.L = L; this.onProgress = onProgress; this.onRows = onRows;
    this.keep = Math.max(0, rowsLeft);
    this.targets = []; this.byKey = new Map(); this.links = []; // links[n - 1]: the target id of [n]
    this.rows = []; this.batch = [];
    this.changed = new Set(); // ids of targets new or changed since the last batch (a batch carries only those)
    this.linkIndex = null; // the listed workbooks by address and by file name, made once the link parts are read
    this.counts = newCounts();
    this.present = newPresent();
    this.notes = [];
    this.sheets = [];
    this.relCache = new Map();
    this.done = 0; this.total = 0; this.part = 0; this.parts = 0;
    this.totals = tally({ unpacked: { limit: L.unpacked, code: 'unpacked' } });
  }

  // ---------- parts ----------
  entry(path) { return path ? this.zip.entries.get(path.toLowerCase()) || null : null; }
  async whole(path, count = true) {
    const e = this.entry(path);
    if (!e) return null;
    if (e.usize > this.L.part) throw new ReadError('too-big', 'part');
    const b = await entryBytes(this.src, e, this.L.part, { ...ZIP_LIMITS, entries: this.L.entries });
    if (count) this.step(e.usize);
    return b;
  }
  async rels(part) {
    if (this.relCache.has(part)) return this.relCache.get(part);
    const out = [];
    const re = this.entry(relsOf(part));
    if (re) this.totals.add('unpacked', re.usize, { part: relsOf(part) });
    const b = await this.whole(relsOf(part), false);
    if (b) parseXml(b, { open: (n, a) => { if (n === 'Relationship') out.push({ id: a.Id, type: REL(a.Type), external: a.TargetMode === 'External', target: a.Target || '', path: a.TargetMode === 'External' ? null : partPath(part, a.Target) }); }, close() {}, text() {} });
    const map = new Map(out.map((r) => [r.id, r]));
    const v = { list: out, byId: map };
    this.relCache.set(part, v);
    return v;
  }
  step(n) {
    this.done += n;
    // (said once every part to read is known, so the total does not change while it is counted)
    if (this.onProgress && this.planned) this.onProgress({ what: 'part', part: this.part, parts: this.parts, name: this.partName, done: Math.min(this.done, this.total), total: this.total });
  }
  begin(path) { this.part++; this.partName = path; }

  // ---------- targets and rows ----------
  targetFor(type, target, extra) {
    const key = type + '\u0000' + target;
    let t = this.byKey.get(key);
    if (!t) { t = { id: this.targets.length, type, target, listed: false, uses: 0, ...extra }; this.targets.push(t); this.byKey.set(key, t); this.changed.add(t.id); }
    return t;
  }
  // the target of a reference found in a formula
  resolve(ref) {
    if (ref.index !== undefined) {
      if (ref.index === 0) return null; // this workbook
      const id = this.links[ref.index - 1];
      if (id !== undefined) return this.targets[id];
      this.counts.broken++;
      return this.targetFor('unknown', `[${ref.index}]`, { index: ref.index });
    }
    const p = ref.path;
    // a path or a file name written in the formula: the linked file with that address, or with that file name (the
    // first in the list of each, as the list is in order; looked up in a map made once, not by going through the list)
    if (!this.linkIndex) {
      const full = new Map(), base = new Map();
      for (const id of this.links) {
        const t = this.targets[id];
        if (!t || t.type !== 'book') continue;
        if (!full.has(t.target)) full.set(t.target, t);
        const b = t.target.replace(/^.*[\\/]/, '');
        if (!base.has(b)) base.set(b, t);
      }
      this.linkIndex = { full, base };
    }
    const hit = this.linkIndex.full.get(p) || (!/[\\/]/.test(p) && this.linkIndex.base.get(p));
    if (hit) return hit;
    return this.targetFor('book', p);
  }
  add(t, kind, sheet, place, text, flags = []) {
    t.uses++;
    this.changed.add(t.id);
    this.counts.rows++;
    if (this.keep <= 0) { this.counts.over++; return; }
    this.keep--;
    let s = text == null ? '' : String(text);
    if (s.length > this.L.text) {
      let k = this.L.text; const c = s.charCodeAt(k - 1); if (c >= 0xd800 && c <= 0xdbff) k--;
      s = s.slice(0, k); flags = [...flags, 'cut']; this.counts.cut++;
    }
    const row = { t: t.id, kind, sheet, place, text: s, flags };
    if (this.onRows) { this.batch.push(row); if (this.batch.length >= 1000) this.flush(); } else this.rows.push(row);
  }
  flush() { if (this.onRows && this.batch.length) { this.onRows(this.batch, this.snapshot()); this.batch = []; } }
  // the targets new or changed since the last batch, as copies (the page keeps them by id): each batch costs what it
  // changed, not every target again
  snapshot() { const out = []; for (const id of this.changed) out.push({ ...this.targets[id] }); this.changed.clear(); return out; }
  // the rows of one formula: one per file it names (a file named twice in it gives one row)
  formula(text, kind, sheet, place, flags) {
    if (!text) return;
    let f = text;
    if (f.length > this.L.formula) { f = f.slice(0, this.L.formula); this.counts.longFormulas++; }
    if (f.indexOf('[') < 0 && f.indexOf("'") < 0) return;
    const seen = new Set();
    for (const r of refsIn(f)) {
      const t = this.resolve(r);
      if (!t || seen.has(t.id)) continue;
      seen.add(t.id);
      this.add(t, kind, sheet, place, text, flags);
    }
  }

  // ---------- the order of the work ----------
  async run() {
    this.zip = await openZip(this.src, { ...ZIP_LIMITS, entries: this.L.entries });
    const has = (n) => this.zip.entries.has(n.toLowerCase());
    if (has('xl/workbook.bin')) throw new ReadError('unsupported', 'xlsb');
    if (has('mimetype') || (has('content.xml') && has('META-INF/manifest.xml'))) throw new ReadError('unsupported', 'ods');
    if (has('word/document.xml')) throw new ReadError('not-a-spreadsheet', 'docx');
    const root = await this.rels('');
    const main = root.list.find((r) => r.type === 'officeDocument' && r.path);
    const wbPath = main && this.entry(main.path) ? main.path : has('xl/workbook.xml') ? 'xl/workbook.xml' : null;
    if (!wbPath) throw new ReadError('not-a-spreadsheet', 'no workbook part');
    this.wbPath = wbPath;
    this.format = 'xlsx';
    const ct = await this.whole('[Content_Types].xml', false);
    if (ct) parseXml(ct, { open: (n, a) => { if (n === 'Override' && a.PartName && a.PartName.replace(/^\//, '').toLowerCase() === wbPath.toLowerCase()) { const c = a.ContentType || ''; this.format = /template\.macroEnabled/i.test(c) ? 'xltm' : /macroEnabled/i.test(c) ? 'xlsm' : /template/i.test(c) ? 'xltx' : /binary/i.test(c) ? 'xlsb' : 'xlsx'; } }, close() {}, text() {} });
    if (this.format === 'xlsb') throw new ReadError('unsupported', 'xlsb');
    const names = [...this.zip.entries.keys()];
    this.present.macros = names.some((k) => /vbaproject\.bin$/.test(k));
    this.present.model = names.some((k) => k.startsWith('xl/model/'));
    this.present.slicers = names.some((k) => /^xl\/(slicercaches|timelinecaches)\//.test(k));
    this.present.legacy = names.some((k) => /^xl\/drawings\/vmldrawing/.test(k) || /\.vml$/.test(k));

    // the plan: every part to be read, found through the relationships (small parts), so the count of bytes has its
    // total before the first large part is read, and the total is checked against the limit before anything else
    const wbRels = await this.rels(wbPath);
    this.wbRels = wbRels;
    const plan = [];
    const want = (path, what, extra = {}) => { const e = this.entry(path); if (!e) { this.counts.missingParts++; return null; } const p = { path, what, size: e.usize, ...extra }; plan.push(p); return p; };
    // the workbook first (sheets, names, the list of linked files, pivot caches)
    plan.push({ path: wbPath, what: 'workbook', size: this.entry(wbPath).usize });
    this.plan = plan;
    for (const p of plan) this.totals.add('unpacked', p.size, { part: p.path });
    this.total = plan.reduce((a, p) => a + p.size, 0);
    this.parts = 1;
    this.begin(wbPath);
    await this.workbook(await this.whole(wbPath));

    const more = [];
    const add = (path, what, extra) => { const e = this.entry(path); if (!e) { this.counts.missingParts++; return; } if (more.some((p) => p.path === path && p.what === what)) return; more.push({ path, what, size: e.usize, ...extra }); };
    for (const l of this.linkParts) add(l.path, 'link', { n: l.n });
    for (const r of wbRels.list) if (r.type === 'connections' && r.path) add(r.path, 'connections');
    for (const c of this.cacheParts) add(c.path, 'cache', { cacheId: c.cacheId });
    for (const sh of this.sheets) {
      if (!sh.path) continue;
      if (!this.entry(sh.path)) { this.counts.missingParts++; continue; }
      add(sh.path, sh.kind === 'chart' ? 'chartsheet' : 'sheet', { sheet: sh });
      const rs = await this.rels(sh.path);
      sh.rels = rs;
      for (const r of rs.list) {
        if (!r.path) continue;
        if (r.type === 'drawing') await this.planDrawing(add, r.path, sh);
        else if (r.type === 'table') { add(r.path, 'table', { sheet: sh }); const tr = await this.rels(r.path); for (const q of tr.list) if (q.type === 'queryTable' && q.path) add(q.path, 'query', { sheet: sh }); }
        else if (r.type === 'pivotTable') add(r.path, 'pivotTable', { sheet: sh });
        else if (r.type === 'queryTable') add(r.path, 'query', { sheet: sh });
        else if (r.type === 'ctrlProp') add(r.path, 'control', { sheet: sh, rid: r.id });
      }
    }
    // a sheet over the limit of one sheet is said as that before the total (the same 2 GiB: the total would say it first)
    for (const p of more) if (p.what === 'sheet' && p.size > this.L.sheet) throw new ReadError('too-big', 'sheet');
    for (const p of more) this.totals.add('unpacked', p.size, { part: p.path });
    this.total += more.reduce((a, p) => a + p.size, 0);
    this.parts = 1 + more.length;
    this.planned = true;
    if (this.onProgress) this.onProgress({ what: 'part', part: 1, parts: this.parts, name: wbPath, done: this.done, total: this.total });

    // the list of linked files, then what refers to them, in the order of the workbook
    this.connections = new Map(); // id -> { name, targets: [target] }
    this.caches = new Map(); // cache part path -> [{ t, text }]
    this.charts = new Map(); // chart part path -> { sheet, place }
    for (const p of more) {
      this.begin(p.path);
      switch (p.what) {
        case 'link': await this.linkPart(p); break;
        case 'connections': await this.connectionsPart(p); break;
        case 'cache': await this.cachePart(p); break;
        case 'sheet': await this.sheetPart(p.path, p.sheet); break;
        case 'chartsheet': this.step(p.size); break;
        case 'drawing': await this.drawingPart(p); break;
        case 'chart': await this.chartPart(p); break;
        case 'table': await this.tablePart(p); break;
        case 'pivotTable': await this.pivotTablePart(p); break;
        case 'query': await this.queryPart(p); break;
        case 'control': await this.controlPart(p); break;
        default: this.step(p.size);
      }
    }
    this.namesDone();
    // pivot caches that no PivotTable of the sheets uses: their source is still a link
    for (const [path, srcs] of this.caches) if (!this.usedCaches || !this.usedCaches.has(path)) for (const s of srcs) this.add(s.t, 'pivot', '', path.replace(/^.*\//, ''), s.text);
    this.flush();
  }

  async planDrawing(add, path, sh) {
    add(path, 'drawing', { sheet: sh });
    const dr = await this.rels(path);
    for (const r of dr.list) if (r.type === 'chart' && r.path) add(r.path, 'chart', { sheet: sh, drawing: path, rid: r.id });
  }

  // ---------- workbook.xml ----------
  async workbook(b) {
    const sheets = this.sheets, names = [], refs = [], caches = [];
    let name = null, text = '';
    parseXml(b, {
      open: (n, a) => {
        if (n === 'sheet') {
          if (sheets.length >= 4096) throw new ReadError('too-big', 'sheets');
          const rel = this.wbRels.byId.get(idOf(a));
          const kind = !rel || !rel.path ? 'missing' : rel.type === 'worksheet' ? 'sheet' : rel.type === 'chartsheet' ? 'chart' : rel.type === 'dialogsheet' ? 'dialog' : /macrosheet/i.test(rel.type) ? 'macro' : 'other';
          // (its relationship is not there, or is of a kind this reader does not know: not looked at)
          if (kind === 'missing' || kind === 'other') this.counts.unreadSheets++;
          sheets.push({ name: unescapeX(a.name || ''), kind, path: kind === 'missing' || kind === 'other' ? null : rel.path });
        } else if (n === 'definedName') { name = { name: a.name || '', local: a.localSheetId !== undefined ? Number(a.localSheetId) : null, hidden: a.hidden === '1' || a.hidden === 'true' }; text = ''; }
        else if (n === 'externalReference') refs.push(idOf(a));
        else if (n === 'pivotCache') caches.push({ cacheId: a.cacheId, rid: idOf(a) });
      },
      close: (n) => { if (n === 'definedName' && name) { name.text = text; names.push(name); name = null; } },
      text: (t) => { if (name) { text += t; if (text.length > this.L.formula * 2) text = text.slice(0, this.L.formula * 2); } },
    });
    // the list of linked files: [n] is the n-th externalReference
    this.linkParts = [];
    refs.forEach((rid, k) => {
      const rel = this.wbRels.byId.get(rid);
      if (rel && rel.path) this.linkParts.push({ path: rel.path, n: k + 1 });
      else this.counts.missingParts++;
    });
    // until a link part is read its file is not known: a placeholder that the part fills in. Two entries of the list
    // that name the same part are the same file: [n] of both goes to one target (the part is read once)
    const byPart = new Map();
    this.linkParts.forEach((l) => {
      let id = byPart.get(l.path);
      if (id === undefined) { id = this.targetFor('pending', String(l.n), { index: l.n, listed: true }).id; byPart.set(l.path, id); }
      this.links[l.n - 1] = id;
    });
    this.cacheParts = [];
    for (const c of caches) { const rel = this.wbRels.byId.get(c.rid); if (rel && rel.path) this.cacheParts.push({ path: rel.path, cacheId: c.cacheId }); }
    this.names = names;
  }
  // the defined names are looked at once the linked files are known (after the link parts)
  namesDone() {
    if (this.namesSeen) return;
    this.namesSeen = true;
    for (const nm of this.names || []) {
      const sheet = nm.local !== null && this.sheets[nm.local] ? this.sheets[nm.local].name : '';
      const before = this.counts.rows;
      this.formula(nm.text, 'name', sheet, nm.name, nm.hidden ? ['hidden'] : []);
      if (nm.hidden && this.counts.rows > before) this.counts.hiddenNames++;
    }
  }

  // ---------- xl/externalLinks/externalLinkN.xml ----------
  async linkPart(p) {
    const b = await this.whole(p.path);
    const rels = await this.rels(p.path);
    let kind = null, target = '', progId = '';
    parseXml(b, { open: (n, a) => {
      if (kind) return;
      if (n === 'externalBook') { kind = 'book'; const r = rels.byId.get(idOf(a)); target = r ? r.target : ''; }
      else if (n === 'ddeLink') { kind = 'dde'; target = `${a.ddeService || ''}|${a.ddeTopic || ''}`; }
      else if (n === 'oleLink') { kind = 'ole'; const r = rels.byId.get(idOf(a)); target = r ? r.target : ''; progId = a.progId || ''; }
    }, close() {}, text() {} });
    const t = this.targets[this.links[p.n - 1]];
    t.type = kind || 'book'; t.target = target; if (progId) t.progId = progId;
    this.changed.add(t.id); this.linkIndex = null;
    if (!kind) t.unread = true;
    // a linked workbook or object whose part does not say where it is (no relationship, or an empty one)
    else if (kind !== 'dde' && !target) { t.noAddress = true; this.counts.noAddress++; }
    if (!this.byKey.has(t.type + '\u0000' + t.target)) this.byKey.set(t.type + '\u0000' + t.target, t);
  }

  // ---------- xl/connections.xml ----------
  async connectionsPart(p) {
    this.namesDone();
    const b = await this.whole(p.path);
    let cur = null;
    const take = (cands) => {
      const seen = new Set();
      for (const [what, v] of cands) {
        if (!v || seen.has(v)) continue;
        seen.add(v);
        const t = this.targetFor('conn', v);
        cur.targets.push({ t, what });
      }
    };
    parseXml(b, {
      open: (n, a) => {
        if (n === 'connection') { cur = { id: a.id, name: a.name || '', cands: [['sourceFile', a.sourceFile], ['odcFile', a.odcFile]], targets: [] }; }
        else if (cur && n === 'dbPr') { const m = /(?:^|;)\s*(?:Data Source|DBQ)\s*=\s*("[^"]*"|[^;]*)/i.exec(a.connection || ''); if (m) { const v = m[1].replace(/^"|"$/g, '').trim(); if (/[\\/]/.test(v)) cur.cands.push(['Data Source', v]); } }
        else if (cur && n === 'webPr') cur.cands.push(['url', a.url]);
        else if (cur && n === 'textPr') cur.cands.push(['sourceFile', a.sourceFile]);
      },
      close: (n) => {
        if (n === 'connection' && cur) {
          take(cur.cands);
          this.connections.set(String(cur.id), cur);
          for (const { t, what } of cur.targets) this.add(t, 'connection', '', cur.name, what);
          cur = null;
        }
      },
      text() {},
    });
  }

  // ---------- pivot caches: xl/pivotCache/pivotCacheDefinitionN.xml ----------
  async cachePart(p) {
    this.namesDone();
    const b = await this.whole(p.path);
    const rels = await this.rels(p.path);
    const out = [];
    let conn = null;
    parseXml(b, { open: (n, a) => {
      if (n === 'cacheSource' && a.connectionId !== undefined) conn = String(a.connectionId);
      else if (n === 'worksheetSource' || n === 'rangeSet') {
        const r = rels.byId.get(idOf(a));
        if (r && r.external) out.push({ t: this.targetFor('book', r.target), text: a.name ? a.name : `${a.sheet ? `'${a.sheet}'!` : ''}${a.ref || ''}` });
      }
    }, close() {}, text() {} });
    if (conn !== null) { const c = this.connections && this.connections.get(conn); if (c) for (const { t } of c.targets) out.push({ t, text: c.name }); }
    this.caches.set(p.path, out);
  }

  // ---------- a worksheet, macro sheet or dialog sheet, read as a stream ----------
  async sheetPart(path, sh) {
    this.namesDone();
    const e = this.entry(path);
    if (e.usize > this.L.sheet) throw new ReadError('too-big', 'sheet');
    const sheet = sh.name, self = this;
    sh.controls = new Map();
    const stack = [];
    let inCell = false, cellRef = '', rowNum = 0, nextCol = 0;
    let fText = null, fAttrs = null;
    let dv = null, cf = null, spark = null, collect = null, other = null;
    const hyperRels = sh.rels ? sh.rels.byId : new Map();
    const objects = new Set();
    const h = {
      open(n, a, empty) {
        stack.push(n);
        if (n === 'row') { rowNum = a.r !== undefined ? Number(a.r) : rowNum + 1; nextCol = 0; }
        else if (n === 'c') {
          inCell = true;
          if (a.r) { cellRef = a.r; const c = colOf(a.r); nextCol = c + 1; }
          else { cellRef = colName(nextCol) + rowNum; nextCol++; }
        } else if (n === 'f' && inCell) { fText = ''; fAttrs = a; }
        else if (n === 'dataValidation') { dv = { sqref: a.sqref || '', formulas: [] }; }
        else if (n === 'conditionalFormatting') { cf = { sqref: a.sqref || '', formulas: [] }; }
        else if (n === 'sparkline') { spark = { sqref: '', formulas: [] }; }
        else if ((n === 'formula1' || n === 'formula2') && dv) collect = { into: dv.formulas, text: '' };
        else if (n === 'formula' && cf) collect = { into: cf.formulas, text: '' };
        else if (n === 'f' && (cf || spark) && !collect) collect = { into: (cf || spark).formulas, text: '' };
        else if (n === 'f' && !inCell && !collect && !dv) other = { text: '', where: stack[stack.length - 2] || n };
        else if (n === 'sqref' && (dv || cf || spark)) collect = { sqref: dv || cf || spark, text: '' };
        else if (n === 'hyperlink') {
          const r = hyperRels.get(idOf(a));
          if (r && r.external) {
            const k = linkKind(r.target);
            if (k === 'web' || k === 'unsafe') { self.counts.web++; }
            else self.add(self.targetFor('file', r.target), 'hyperlink', sheet, a.ref || '', a.location ? '#' + a.location : '', []);
          }
        } else if (n === 'oleObject') {
          if (a.link && !objects.has(a.shapeId)) { objects.add(a.shapeId); self.formula(a.link, 'object', sheet, a.shapeId ? `shape ${a.shapeId}` : (a.progId || ''), []); }
        } else if (n === 'control') { const id = idOf(a); if (id && a.name) sh.controls.set(id, a.name); }
      },
      close(n) {
        stack.pop();
        if (n === 'c') inCell = false;
        else if (n === 'f' && inCell && fText !== null) {
          const t = fAttrs.t, place = (t === 'shared' || t === 'array') && fAttrs.ref ? fAttrs.ref : cellRef;
          if (fText) self.formula(fText, 'cell', sheet, place, t === 'shared' && fAttrs.ref ? ['shared'] : t === 'array' ? ['array'] : []);
          fText = null;
        } else if (collect && (n === 'formula1' || n === 'formula2' || n === 'formula' || n === 'f' || n === 'sqref')) {
          if (collect.sqref) collect.sqref.sqref = collect.text.trim(); else collect.into.push(collect.text);
          collect = null;
        } else if (n === 'f' && other) { self.formula(other.text, 'other', sheet, other.where, []); other = null; }
        else if (n === 'dataValidation' && dv) { self.formulas(dv.formulas, 'validation', sheet, dv.sqref); dv = null; }
        else if (n === 'conditionalFormatting' && cf) { self.formulas(cf.formulas, 'format', sheet, cf.sqref); cf = null; }
        else if (n === 'sparkline' && spark) { self.formulas(spark.formulas, 'sparkline', sheet, spark.sqref); spark = null; }
      },
      text(t) {
        if (fText !== null) { if (fText.length < self.L.formula + 1) fText += t; }
        else if (collect) { if (collect.text.length < self.L.formula + 1) collect.text += t; }
        else if (other) { if (other.text.length < self.L.formula + 1) other.text += t; }
      },
    };
    let tok = null, dec = null, k = 0;
    for await (const chunk of entryChunks(this.src, e, this.L.sheet, { ...ZIP_LIMITS, entries: this.L.entries })) {
      if (!tok) { dec = textDecoderFor(chunk); tok = new XmlTokenizer(h); }
      tok.feed(dec.decode(chunk, { stream: true }));
      this.step(chunk.length);
      if ((++k & 7) === 0) this.flush();
    }
    if (!tok) throw new ReadError('damaged', `${path} is empty`);
    tok.feed(dec.decode());
    tok.end();
  }
  // one row per file a place's formulas name (data validation, conditional format, sparkline)
  formulas(list, kind, sheet, place) {
    const seen = new Set();
    for (const f of list) {
      if (!f || (f.indexOf('[') < 0 && f.indexOf("'") < 0)) continue;
      let g = f;
      if (g.length > this.L.formula) { g = g.slice(0, this.L.formula); this.counts.longFormulas++; }
      for (const r of refsIn(g)) {
        const t = this.resolve(r);
        if (!t || seen.has(t.id)) continue;
        seen.add(t.id);
        this.add(t, kind, sheet, place, f, []);
      }
    }
  }

  // ---------- drawings and charts ----------
  async drawingPart(p) {
    const b = await this.whole(p.path);
    const rels = await this.rels(p.path);
    const sheet = p.sheet.name;
    const objs = [];
    let anchor = null, from = null, field = null, cell = '';
    const seen = new Set();
    parseXml(b, {
      open: (n, a) => {
        if (n === 'twoCellAnchor' || n === 'oneCellAnchor' || n === 'absoluteAnchor') { anchor = true; cell = ''; }
        else if (n === 'from' && anchor && !cell) from = { col: '', row: '' };
        else if (from && (n === 'col' || n === 'row')) field = n;
        else if (n === 'sp' || n === 'pic' || n === 'graphicFrame' || n === 'cxnSp' || n === 'grpSp') objs.push({ n, macro: a.macro || '', textlink: a.textlink || '', name: '' });
        else if (n === 'cNvPr' && objs.length && !objs[objs.length - 1].name) objs[objs.length - 1].name = a.name || '';
        else if (n === 'chart' && objs.length) { const r = rels.byId.get(idOf(a)); if (r && r.path && !this.charts.has(r.path)) this.charts.set(r.path, { sheet, place: placeOf(objs[objs.length - 1].name, cell) }); }
        else if (n === 'blip' && Object.keys(a).some((k) => /:link$/.test(k))) this.present.pictureLinks++;
        else if (n === 'hlinkClick') { const r = rels.byId.get(idOf(a)); if (r && r.external) this.present.shapeLinks++; }
      },
      close: (n) => {
        if (n === 'from' && from) { if (/^\d+$/.test(from.col) && /^\d+$/.test(from.row)) cell = colName(Number(from.col)) + (Number(from.row) + 1); from = null; }
        else if (n === 'col' || n === 'row') field = null;
        else if (n === 'sp' || n === 'pic' || n === 'graphicFrame' || n === 'cxnSp' || n === 'grpSp') {
          const o = objs.pop();
          const place = placeOf(o.name, cell);
          for (const [attr, flag] of [['textlink', []], ['macro', ['macro']]]) {
            const f = o[attr];
            if (!f) continue;
            const key = place + '\u0000' + attr + '\u0000' + f;
            if (seen.has(key)) continue;
            seen.add(key);
            this.formula(f, 'shape', sheet, place, flag);
          }
        } else if (n === 'twoCellAnchor' || n === 'oneCellAnchor' || n === 'absoluteAnchor') anchor = null;
      },
      text: (t) => { if (from && field) from[field] += t.trim(); },
    });
  }
  async chartPart(p) {
    const b = await this.whole(p.path);
    const at = this.charts.get(p.path) || { sheet: p.sheet.name, place: p.path.replace(/^.*\//, '') };
    const rels = await this.rels(p.path);
    let f = null;
    const seen = new Set();
    parseXml(b, {
      open: (n, a) => {
        if (n === 'f') f = '';
        else if (n === 'externalData') { const r = rels.byId.get(idOf(a)); if (r && r.external) this.add(this.targetFor('file', r.target), 'chart', at.sheet, at.place, '', ['data']); }
      },
      close: (n) => {
        if (n === 'f' && f !== null) {
          if (!seen.has(f)) { seen.add(f); this.formula(f, 'chart', at.sheet, at.place, []); }
          f = null;
        }
      },
      text: (t) => { if (f !== null && f.length < this.L.formula + 1) f += t; },
    });
  }

  // ---------- tables, PivotTables, query tables, form controls ----------
  async tablePart(p) {
    const b = await this.whole(p.path);
    let table = '', col = '', f = null;
    parseXml(b, {
      open: (n, a) => {
        if (n === 'table') table = a.displayName || a.name || '';
        else if (n === 'tableColumn') col = a.name || '';
        else if (n === 'calculatedColumnFormula' || n === 'totalsRowFormula') f = '';
      },
      close: (n) => { if ((n === 'calculatedColumnFormula' || n === 'totalsRowFormula') && f !== null) { this.formula(f, 'table', p.sheet.name, `${table}[${unescapeX(col)}]`, n === 'totalsRowFormula' ? ['total'] : []); f = null; } },
      text: (t) => { if (f !== null && f.length < this.L.formula + 1) f += t; },
    });
  }
  async pivotTablePart(p) {
    const b = await this.whole(p.path);
    const rels = await this.rels(p.path);
    let name = '', ref = '';
    parseXml(b, { open: (n, a) => { if (n === 'pivotTableDefinition') name = a.name || ''; else if (n === 'location') ref = a.ref || ''; }, close() {}, text() {} });
    const cache = rels.list.find((r) => r.type === 'pivotCacheDefinition' && r.path);
    if (!cache) return;
    (this.usedCaches ||= new Set()).add(cache.path);
    for (const s of this.caches.get(cache.path) || []) this.add(s.t, 'pivot', p.sheet.name, placeOf(name, ref), s.text);
  }
  async queryPart(p) {
    const b = await this.whole(p.path);
    let name = '', conn = null;
    parseXml(b, { open: (n, a) => { if (n === 'queryTable') { name = a.name || ''; conn = a.connectionId !== undefined ? String(a.connectionId) : null; } }, close() {}, text() {} });
    const c = conn !== null && this.connections.get(conn);
    if (c) for (const { t } of c.targets) this.add(t, 'query', p.sheet.name, name, c.name);
  }
  async controlPart(p) {
    const b = await this.whole(p.path);
    const name = (p.sheet.controls && p.sheet.controls.get(p.rid)) || p.path.replace(/^.*\//, '');
    parseXml(b, { open: (n, a) => {
      if (n !== 'formControlPr') return;
      for (const k of Object.keys(a)) if (/^fmla/.test(k)) this.formula(a[k], 'control', p.sheet.name, name, []);
    }, close() {}, text() {} });
  }

  result() {
    // a link part that was never read (missing): its number stays, its file is not known
    for (const t of this.targets) if (t.type === 'pending') { t.type = 'book'; t.target = ''; t.unread = true; }
    return {
      format: this.format,
      sheets: this.sheets.map((s) => ({ name: s.name, kind: s.kind })),
      targets: this.targets,
      rows: this.onRows ? null : this.rows,
      counts: this.counts,
      present: this.present,
      parts: this.parts,
      bytes: this.total,
    };
  }
}
const placeOf = (name, cell) => (name && cell ? `${name} (${cell})` : name || cell || '');
