// JSON to Excel: from the events of the reader (src/json-read.js) to sheets. No DOM here: the worker
// (src/json-worker.js) and the Node tests (tests/json-to-excel.mjs) run the same jobs. The rules are written out for a
// person in research/json-to-excel/SOURCES.md ("How a JSON file becomes sheets"); research/json-to-excel/check.py is a
// second implementation of them in Python that shares no code with this file.
//
// The file is read again for each pass, in pieces (nothing keeps the whole file or a tree of it):
//   scan   the paths of keys (an array's items share the path of the array), what each path holds, the values read; the
//          paths whose arrays hold objects (each may become a sheet of its own)
//   plan   the rows and columns for the settings (mode, which arrays get a sheet, which column a child sheet carries),
//          the first rows of each sheet, every count and the values' account
//   write  the same rows again into an .xlsx (each sheet a part of the ZIP written as its rows come) or CSV files; the
//          .xlsx is read back (src/sheet-read) and compared, sheet by sheet, with what was written
//
// Modes:
//   'sheets'  each chosen path whose arrays hold objects is a sheet: one row per item, with Parent row (the row of the
//             record it came from, on the sheet before), Parent <key> (a column of that record, when one is carried)
//             and Item (its place in the array, from 1); the record keeps "<path> (rows)": how many rows it has there
//   'one'     one sheet, one row per innermost item; the cells of the record and of each item above it are repeated on
//             each of its rows; the items of two arrays side by side are rows one after the other (never paired)
//   'cell'    every array stays in its cell as JSON text (["gift","rush"])
// In every mode an array whose items are not objects stays in its cell, unless its path is a sheet.
import { Lexer, readText, JsonError, numberCell, dateLike } from './json-read.js';
import { xlsxText, xlsxAttr, xmlCanHold, csvFormula } from './safe-out.js';

export const LIMITS = {
  paths: 100000,           // different paths of keys in one file
  sheets: 200,             // sheets made from the file (the first, and one for each array chosen)
  columns: 16384,          // columns of one sheet (as many as an Excel sheet has)
  cells: 8000000,          // cells with a value in all sheets together, repeated ones each time
  chars: 256 * 1048576,    // characters in those cells together
  names: 16 * 1048576,     // characters of the column names together
  cellText: 16 * 1048576,  // characters of the JSON text of one array kept in a cell
  lines: 100,              // JSON Lines lines not read, listed one by one (each is counted)
};
// (the same object under a second name, for the hostile seed's over cases: src/json-read.js has its own LIMITS)
export { LIMITS as TABLE_LIMITS };
export const EXCEL = { rows: 1048576, columns: 16384, cell: 32767 }; // Excel specifications and limits (Microsoft)
export const PREVIEW = { rows: 50, columns: 50 };
export const ABOUT = 'About this workbook';
export const KEY_CHOICES = 200; // columns of a record offered to copy into the sheets under it (the rest are counted)

// ---------- what the passes count (each is said by the page, src/tools/json-to-excel.js) ----------
//   values: N: strings, numbers, true, false and null read (not keys)
//   nulls: of them null
//   dupKeys: keys written a second time in one object: both values kept, the second as "key (2)"
//   halves: halves of a UTF-16 pair written alone (\uD83D): no character, read as U+FFFD
//   unreadable: bytes that are not UTF-8 (or UTF-16), read as U+FFFD
//   records: JSON Lines: lines read
//   blankLines: JSON Lines: lines of white space only, passed over
//   badLines: JSON Lines: lines that could not be read, left out
export const newCounts = () => ({ values: 0, nulls: 0, dupKeys: 0, halves: 0, unreadable: 0, records: 0, blankLines: 0, badLines: 0 });
//   placed: M: cells holding a value of the file (a string, number, true or false)
//   nullsLeft: L: null values, left as empty cells
//   arrays: K: arrays kept in a cell as JSON text
//   inside: P: the values inside those arrays
//   repeated: cells repeated from a record onto more rows (one sheet), and Parent <key> cells
//   made: cells the page adds: Parent row, Item, "<path> (rows)"
//   missing: cells left empty because the record has no value there (own sheets, arrays in a cell)
//   emptyArrays: [] (an empty cell, or 0 rows)
//   emptyObjects: {} that are not rows: no cell of their own
//   notArray: an object or a value where other records have an array of objects: one row of that sheet
//   scalarItems: items that are not objects in an array that makes rows: in the column "value" (one sheet: in the
//     column of the list's own path, "value" at the top)
//   longNames: column names longer than an Excel cell (32,767), cut there (with room for " (2)" when two are then the same)
//   longNumbers: whole numbers of 16 digits or more, kept as text as written
//   outOfRange: numbers an Excel cell cannot hold (1e400, 1e-400), kept as text as written
//   digits: decimals with more than 15 significant digits: number cells, which Excel shows to 15
//   negZero: -0 and the like: number cells 0
//   dates: text in a date or time form (2026-01-02), kept as text as written
//   renamed: column names made different with (2), (3) (two paths written the same way)
//   sheetNames: sheet names changed to what Excel allows (31 characters, no [ ] : * ? / \, each different)
export const newPlanCounts = () => ({ placed: 0, nullsLeft: 0, arrays: 0, inside: 0, repeated: 0, made: 0, missing: 0, emptyArrays: 0, emptyObjects: 0, notArray: 0, scalarItems: 0, longNames: 0, longNumbers: 0, outOfRange: 0, digits: 0, negZero: 0, dates: 0, renamed: 0, sheetNames: 0 });
// counted as the cells are written (the account counts each cell where it is written, so a cell lost on the way is a
// difference, not a count copied from the plan)
export const newWritten = () => ({ placed: 0, arrays: 0, repeated: 0, made: 0, cells: 0, long: 0, controls: 0, formulas: 0 });

// ---------- paths ----------
// A path: one key (and the how-manyth time it is written in its object: dup) under its parent; the items of an array
// have the path of the array.
class Node {
  constructor(parent, key, dup, id) {
    this.parent = parent; this.key = key; this.dup = dup; this.id = id; this.kids = null;
    this.objItems = 0;   // objects that are items of an array here (a path of rows when > 0)
    this.own = 0;        // values here (as items or not, inside arrays of arrays here too)
    this.values = 0;     // values here and under (filled after the scan)
  }
  kid(key, dup) { const a = this.kids && this.kids.get(key); return a ? a[dup - 1] : undefined; }
}
export const segName = (key, dup) => (dup > 1 ? `${key} (${dup})` : key);

// the how-manyth time a key is written in its object: a short list while the object has few keys, a Map past that
class Keys {
  constructor() { this.list = []; this.map = null; }
  add(k) {
    if (this.map) { const n = (this.map.get(k) || 0) + 1; this.map.set(k, n); return n; }
    let n = 1;
    for (const x of this.list) if (x === k) n++;
    this.list.push(k);
    if (this.list.length > 16) { this.map = new Map(); for (const x of this.list) this.map.set(x, (this.map.get(x) || 0) + 1); this.list = null; }
    return n;
  }
}

// ---------- pass 1: scan ----------
class Scan {
  constructor(limits) { this.limits = limits; this.nodes = []; this.root = this.node(null, null, 0); this.stack = []; this.counts = newCounts(); this.top = null; }
  node(parent, key, dup) {
    if (this.nodes.length > this.limits.paths) throw new JsonError('paths', { limit: this.limits.paths });
    const n = new Node(parent, key, dup, this.nodes.length);
    this.nodes.push(n);
    if (parent) { if (!parent.kids) parent.kids = new Map(); let a = parent.kids.get(key); if (!a) parent.kids.set(key, (a = [])); a[dup - 1] = n; }
    return n;
  }
  begin(t) {
    const f = this.stack[this.stack.length - 1];
    if (!f) { this.top = t === 2 ? 'array' : 'object'; this.stack.push({ t, node: this.root, keys: t === 1 ? new Keys() : null }); return; }
    if (f.cell) { this.stack.push({ cell: f.cell }); return; }
    if (f.t === 1) { const n = f.node.kid(f.key, f.dup) || this.node(f.node, f.key, f.dup); this.stack.push({ t, node: n, keys: t === 1 ? new Keys() : null }); return; }
    if (t === 1) { f.node.objItems++; this.stack.push({ t, node: f.node, keys: new Keys() }); return; }
    this.stack.push({ cell: f.node }); // an array in an array: kept in a cell (its values counted on that path)
  }
  end() { this.stack.pop(); }
  key(k) { const f = this.stack[this.stack.length - 1]; if (f.cell) return; f.key = k; f.dup = f.keys.add(k); if (f.dup > 1) this.counts.dupKeys++; }
  scalar(kind) {
    const c = this.counts;
    c.values++; if (kind === 'z') c.nulls++;
    const f = this.stack[this.stack.length - 1];
    if (!f) { this.top = 'scalar'; this.root.own++; return; }
    if (f.cell) { f.cell.own++; return; }
    if (f.t === 1) { (f.node.kid(f.key, f.dup) || this.node(f.node, f.key, f.dup)).own++; return; }
    f.node.own++;
  }
  badLine() {}
  blank() {}
}

// the paths whose arrays hold objects, each under the sheet it would belong to: [{ id, node, parent (a path node: the
// first sheet's is the root), path (from the record of its parent sheet), full (from the record of the first sheet:
// the sheet's name), items }], in the order first met
export function tablePaths(root) {
  const out = [];
  const walk = (table, tableFull, node, prefix) => {
    if (!node.kids) return;
    for (const list of node.kids.values()) for (const c of list) {
      if (!c) continue;
      // (null: no path yet; an empty key "" is a path of its own, so {"": {"items": [...]}} gives the sheet .items)
      const path = prefix !== null ? `${prefix}.${segName(c.key, c.dup)}` : segName(c.key, c.dup);
      if (c.objItems > 0) { const full = tableFull !== null ? `${tableFull}.${path}` : path; out.push({ id: c.id, node: c, parent: table, path, full, items: c.objItems }); walk(c, full, c, null); }
      else walk(table, tableFull, c, path);
    }
  };
  walk(root, null, root, null);
  return out;
}

async function lex(file, lexer, onBytes, piece) {
  const r = await readText(file, (t) => lexer.push(t), { onBytes, piece });
  lexer.end();
  return r;
}

// scan(file) -> { root, nodes, top, jsonl, skip, counts, bad, encoding, tables }. A file named .jsonl or .ndjson is read
// as JSON Lines; so is a file whose first value is on its first line and is followed, after a \n, by another value.
export async function scan(file, { onBytes = () => {}, piece, limits = LIMITS } = {}) {
  let jsonl = /\.(jsonl|ndjson)$/i.test(file.name || '');
  let s, r, lx;
  if (!jsonl) {
    s = new Scan(limits);
    lx = new Lexer(s);
    try { r = await lex(file, lx, onBytes, piece); }
    catch (e) { if (!(e instanceof JsonError && e.code === 'extra' && e.info.jsonlLike)) throw e; jsonl = true; }
  }
  const bad = [];
  let skip = null;
  if (jsonl) {
    // first the lines that cannot be read, then the file again without them
    skip = new Set();
    const v = { begin() {}, end() {}, key() {}, scalar() {}, blank() {}, badLine: (b) => { skip.add(b.index); if (bad.length < limits.lines) bad.push(b); } };
    await lex(file, new Lexer(v, { jsonl: true }), onBytes, piece);
    s = new Scan(limits);
    lx = new Lexer(s, { jsonl: true, skip });
    r = await lex(file, lx, onBytes, piece);
    s.top = 'array';
    s.counts.records = lx.records; s.counts.blankLines = lx.blank; s.counts.badLines = skip.size;
  }
  s.counts.halves = lx.halves;
  s.counts.unreadable = r.unreadable;
  for (let i = s.nodes.length - 1; i >= 0; i--) { const n = s.nodes[i]; n.values += n.own; if (n.parent) n.parent.values += n.values; }
  return { root: s.root, nodes: s.nodes, top: s.top, jsonl, skip, counts: s.counts, bad, encoding: r.encoding, tables: tablePaths(s.root) };
}

// the lists given a sheet at first: each path whose parent has one, up to the limit of sheets
export function firstChoice(sc, limits = LIMITS) { return firstOf(sc, limits).chosen; }
// and left: the lists that would have had one but for the limit (kept in their cells; the page says how many)
export function firstOf(sc, limits = LIMITS) {
  const on = new Set([sc.root.id]), chosen = [];
  let left = 0;
  for (const x of sc.tables) {
    if (!on.has(x.parent.id)) continue;
    if (chosen.length + 1 < limits.sheets) { on.add(x.id); chosen.push(x.id); } else left++;
  }
  return { chosen, left };
}

// ---------- names ----------
// a sheet name Excel takes: no [ ] : * ? / \ (each made _), no control character, no ' at either end, at most 31
// characters (not between the two halves of a pair), not empty; then each different from the others in any case (and
// from "History", which Excel keeps, and from the last sheet's name): "name (2)", cut to fit
const NOT_SHEET = /[[\]:*?/\\\u0000-\u001f￾￿]/g;
export function sheetBase(s) {
  let t = String(s).replace(NOT_SHEET, '_').replace(/^'|'$/g, '_');
  if (t.length > 31) { t = t.slice(0, 31); if (/[\ud800-\udbff]$/.test(t)) t = t.slice(0, 30); }
  return t || 'Sheet';
}
export function sheetNames(wanted) {
  const used = new Set(['history', ABOUT.toLowerCase()]), next = new Map(), out = [];
  for (const w of wanted) {
    let n = sheetBase(w);
    if (used.has(n.toLowerCase())) {
      const base = n.toLowerCase();
      let k = next.get(base) || 2, cand;
      do {
        const suf = ` (${k++})`;
        let b = n.slice(0, 31 - suf.length);
        if (/[\ud800-\udbff]$/.test(b)) b = b.slice(0, -1);
        cand = b + suf;
      } while (used.has(cand.toLowerCase()));
      next.set(base, k);
      n = cand;
    }
    used.add(n.toLowerCase());
    out.push(n);
  }
  return out;
}

// ---------- sheets while a pass reads ----------
// A column path of a sheet: one key (with its dup) under its parent, from the record of the sheet. own: the column of
// the values here; rows: the column "<path> (rows)" when the path is a sheet of its own; value: the column "value" of
// items that are not objects
class Col {
  constructor(parent, key, dup) { this.parent = parent; this.key = key; this.dup = dup; this.kids = null; this.own = -1; this.rows = -1; this.value = -1; }
  kid(key, dup) {
    if (!this.kids) this.kids = new Map();
    let a = this.kids.get(key); if (!a) this.kids.set(key, (a = []));
    return a[dup - 1] || (a[dup - 1] = new Col(this, key, dup));
  }
  path() { const s = []; for (let c = this; c.parent; c = c.parent) s.push(segName(c.key, c.dup)); return s.reverse().join('.'); }
}
class Table {
  constructor(b, { id, parent, path, wanted, rowNo, key }) {
    this.id = id; this.parent = parent; this.path = path; this.wanted = wanted;
    this.colRoot = new Col(null, null, 0);
    this.names = []; this.used = new Set(); this.next = new Map(); this.wantedNames = []; this.madeFlags = [];
    this.rows = 0; this.touched = 0; this.preview = []; this.kidsOf = false; this.perParent = null;
    this.key = key; // the column of the parent sheet carried here: { key, dup, name, vals } (the write pass)
    this.rowCol = parent && rowNo ? this.add(b, 'Parent row', true) : -1;
    this.keyCol = parent && key ? this.add(b, `Parent ${key.name}`, true) : -1;
    this.itemCol = parent ? this.add(b, 'Item', true) : -1;
    this.madeCols = this.names.length;
  }
  // a new column named name (made different from those before: "name (2)")
  add(b, name, made = false) {
    if (this.names.length >= b.limits.columns) throw new JsonError('columns', { limit: b.limits.columns, sheet: this.wanted });
    this.wantedNames.push(name); this.madeFlags.push(made);
    const n = uniqueName(this.used, this.next, name);
    if (name.length > EXCEL.cell) b.c.longNames++;
    if (n !== fitName(name, EXCEL.cell) && !made) b.c.renamed++;
    this.names.push(n);
    b.nameChars += n.length;
    if (b.nameChars > b.limits.names) throw new JsonError('names', { limit: b.limits.names });
    return this.names.length - 1;
  }
}
// a column name made different from those used before: the name itself, else "name (2)", "name (3)" … (next: the number
// to try first for each name, so a name written ten thousand times is not looked for from (2) each time)
// A name longer than an Excel cell is cut to EXCEL.cell first (not between the halves of a pair), and a suffix keeps
// it there: two long names that are the same once cut become "name (2)" (2026-12-17: cut silently in the header cell)
const fitName = (s, n) => { if (s.length <= n) return s; let t = s.slice(0, n); if (/[\ud800-\udbff]$/.test(t)) t = t.slice(0, -1); return t; };
function uniqueName(used, next, name) {
  const base = fitName(name, EXCEL.cell);
  let n = base;
  if (used.has(n)) {
    const as = (k) => fitName(name, EXCEL.cell - ` (${k})`.length) + ` (${k})`;
    let k = next.get(base) || 2;
    while (used.has(as(k))) k++;
    n = as(k); next.set(base, k + 1);
  }
  used.add(n);
  return n;
}
// the names of a sheet's columns made different again from the names wanted (the plan puts Parent <key> in its place
// after the pass, as the write pass makes it from the start) -> { names, renamed }
export function namesOf(wanted, made) {
  const used = new Set(), next = new Map(), names = [];
  let renamed = 0;
  wanted.forEach((w, i) => { const n = uniqueName(used, next, w); if (n !== fitName(w, EXCEL.cell) && !made[i]) renamed++; names.push(n); });
  return { names, renamed };
}

// The JSON text of an array kept in a cell, as it is read: keys and strings written again as JSON (RFC 8259 7: " \ and
// control characters escaped, nothing else), numbers as written, no spaces
export const jsonString = (s) => {
  let out = '"', last = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 32 && c !== 34 && c !== 92) continue;
    out += s.slice(last, i) + (c === 34 ? '\\"' : c === 92 ? '\\\\' : c === 8 ? '\\b' : c === 12 ? '\\f' : c === 10 ? '\\n' : c === 13 ? '\\r' : c === 9 ? '\\t' : '\\u' + c.toString(16).padStart(4, '0'));
    last = i + 1;
  }
  return out + s.slice(last) + '"';
};
class CellText {
  constructor(limit) { this.parts = []; this.groups = []; this.len = 0; this.limit = limit; this.stack = []; this.values = 0; }
  // (parts joined in groups of 8,192, not into the text so far: joining into the text so far copied it each time, 2026-12-17)
  put(s) { this.len += s.length; if (this.len > this.limit) throw new JsonError('cell-text', { limit: this.limit }); this.parts.push(s); if (this.parts.length > 8192) { this.groups.push(this.parts.join('')); this.parts = []; } }
  sep() { const f = this.stack[this.stack.length - 1]; if (!f) return; if (f.keyed) f.keyed = false; else if (f.n++ > 0) this.put(','); }
  begin(t) { this.sep(); this.put(t === 1 ? '{' : '['); this.stack.push({ t, n: 0, keyed: false }); }
  end() { const f = this.stack.pop(); this.put(f.t === 1 ? '}' : ']'); }
  key(k) { this.sep(); this.put(jsonString(k) + ':'); this.stack[this.stack.length - 1].keyed = true; }
  scalar(kind, text) { this.sep(); this.values++; this.put(kind === 's' ? jsonString(text) : text); }
  text() { if (this.groups.length) { this.groups.push(this.parts.join('')); this.parts = [this.groups.join('')]; this.groups = []; } return this.parts.length === 1 ? this.parts[0] : this.parts.join(''); }
}

// A cell: [column, kind ('n' | 'b' | 's'), value, origin ('m' a value of the file, 'k' an array kept as text, 'r'
// repeated from a record, 'g' made by the page)]
//
// The builder: the events of one pass to rows, given to sink.row(table, no, cells) as each row is whole (cells in the
// order of their columns). settings: { mode, chosen: [path ids made sheets], keys: { table id: 'auto' | 'none' |
// [key, dup] } }. carry (the write pass): from the plan, the column each sheet carries and its values per row.
class Builder {
  constructor(sc, settings, { limits = LIMITS, carry = null, stem = 'data' } = {}) {
    this.sc = sc; this.limits = limits; this.sink = null; this.c = newPlanCounts(); this.nameChars = 0;
    this.mode = settings.mode === 'one' ? 'one' : settings.mode === 'cell' ? 'cell' : 'sheets';
    this.one = this.mode === 'one';
    const single = sc.top !== 'array'; // one record: the sheets under it need no Parent row
    const chosen = new Set(this.mode === 'cell' ? [] : settings.chosen || firstChoice(sc, limits));
    this.byNode = new Map(); this.tables = [];
    const first = new Table(this, { id: sc.root.id, parent: null, path: '', wanted: stem });
    this.byNode.set(sc.root.id, first); this.tables.push(first);
    for (const x of sc.tables) {
      const parent = this.byNode.get(x.parent.id);
      if (!parent || !chosen.has(x.id)) continue;
      if (this.one) { this.byNode.set(x.id, first); continue; }
      if (this.tables.length >= limits.sheets) throw new JsonError('sheets', { limit: limits.sheets });
      const key = (carry && carry.get(parent.id)) || null;
      const t = new Table(this, { id: x.id, parent, path: x.path, wanted: x.full, rowNo: !(single && parent === first), key });
      parent.kidsOf = true;
      this.byNode.set(x.id, t); this.tables.push(t);
    }
    const names = sheetNames(this.tables.map((t) => t.wanted));
    this.tables.forEach((t, i) => { if (names[i] !== t.wanted) this.c.sheetNames++; t.sheet = names[i]; });
    // the plan pass watches the columns a sheet may carry into its child sheets
    const keys = settings.keys || {};
    for (const t of this.tables) {
      if (carry || !t.kidsOf) continue;
      const w = keys[t.id];
      const cands = Array.isArray(w) ? [[w[0], w[1]]] : w === 'none' ? [] : [['id', 1], ['_id', 1]];
      t.watch = cands.map(([k, d]) => ({ key: k, dup: d, name: segName(k, d), vals: [], seen: new Set(), full: true, chosen: Array.isArray(w) }));
    }
    this.stack = []; this.oneRows = 0;
  }
  // ---- rows ----
  newRow(t, parent, item) {
    const r = { t, no: 0, cells: [], touched: 0, parent, kids: this.one ? [] : null, leaves: 0 };
    if (this.one) { if (parent) parent.kids.push(r); return r; }
    r.no = ++t.rows + 1;
    if (t.parent) {
      if (t.rowCol >= 0) r.cells.push([t.rowCol, 'n', parent.no, 'g']);
      if (t.keyCol >= 0) { const v = t.key.vals[parent.no]; if (v) r.cells.push([t.keyCol, v[0], v[1], 'r']); }
      r.cells.push([t.itemCol, 'n', item, 'g']);
      if (!t.perParent) t.perParent = [];
      t.perParent[parent.no] = (t.perParent[parent.no] || 0) + 1;
    }
    return r;
  }
  // a value placed in its column (touched: the column holds that record's value there, a value or empty)
  put(r, col, kind, v, origin) { r.touched++; if (kind !== null) r.cells.push([col, kind, v, origin]); }
  done(r) {
    if (this.one) { if (!r.parent) this.emitOne(r); return; }
    const t = r.t;
    t.touched += r.touched;
    if (t.watch) for (const w of t.watch) {
      const list = t.colRoot.kids && t.colRoot.kids.get(w.key), own = list && list[w.dup - 1] ? list[w.dup - 1].own : -1;
      let x = null;
      if (own >= 0) for (const c of r.cells) if (c[0] === own && c[3] === 'm') { x = c; break; }
      if (!x) { w.full = false; continue; }
      w.vals[r.no] = [x[1], x[2]];
      if (!w.chosen && w.full) { const k = x[1] + '\u0001' + x[2]; if (w.seen.has(k)) { w.full = false; w.seen = null; } else w.seen.add(k); }
    }
    // the rows one sheet would have (for the page: does the one-sheet mode fit Excel's rows?)
    const l = r.leaves || 1;
    if (r.parent) r.parent.leaves += l; else this.oneRows += l;
    r.cells.sort((a, b) => a[0] - b[0]);
    this.sink.row(t, r.no, r.cells);
  }
  // one sheet: the rows of a record, one per innermost item, the cells above it repeated
  emitOne(root) {
    const t = this.tables[0];
    const expand = (r) => {
      if (!r.kids.length) return [r.cells];
      const out = [];
      for (const k of r.kids) for (const row of expand(k)) out.push(row);
      return out.map((row, i) => (i === 0 ? r.cells : r.cells.map((c) => [c[0], c[1], c[2], 'r'])).concat(row));
    };
    for (const cells of expand(root)) {
      cells.sort((a, b) => a[0] - b[0]);
      this.sink.row(t, ++t.rows + 1, cells);
    }
    this.oneRows = t.rows;
  }
  // ---- the column of a value ----
  ownCol(t, col) { if (col.own < 0) col.own = t.add(this, col.path() || 'value'); return col.own; }
  rowsCol(t, col) { if (col.rows < 0) col.rows = t.add(this, `${col.path()} (rows)`); return col.rows; }
  valueCol(t, col) {
    if (this.one && col.parent) return this.ownCol(t, col);
    if (col.value < 0) col.value = t.add(this, 'value');
    return col.value;
  }
  // a value of the file: its cell and the counts of what it is
  place(r, col, kind, text) {
    const c = this.c;
    if (kind === 'z') { c.nullsLeft++; this.put(r, col, null); return; }
    if (kind === 's') { if (dateLike(text)) c.dates++; this.put(r, col, 's', text, 'm'); return; }
    if (kind === 't' || kind === 'f') { this.put(r, col, 'b', kind === 't', 'm'); return; }
    const x = numberCell(text);
    if (x.t === 's') { if (x.why === 'long') c.longNumbers++; else c.outOfRange++; this.put(r, col, 's', text, 'm'); return; }
    if (x.negZero) c.negZero++;
    if (x.digits) c.digits++;
    this.put(r, col, 'n', x.v, 'm');
  }
  // ---- events ----
  kidNode(f) { const n = f.node.kid(f.key, f.dup); if (!n) throw new JsonError('changed'); return n; }
  sheetOf(node) { const t = this.byNode.get(node.id); return t && node !== this.sc.root ? t : null; }
  begin(t) {
    const f = this.stack[this.stack.length - 1];
    if (f && f.text) { f.text.begin(t); this.stack.push({ text: f.text, inner: true }); return; }
    if (!f) {
      const tbl = this.tables[0];
      if (t === 2) { this.stack.push({ t: 2, table: tbl, col: tbl.colRoot, node: this.sc.root, n: 0, parentRow: null }); return; }
      this.stack.push({ t: 1, row: this.newRow(tbl, null, 0), table: tbl, col: tbl.colRoot, node: this.sc.root, keys: new Keys(), any: false, record: true });
      return;
    }
    if (f.t === 1) {
      f.any = true;
      const node = this.kidNode(f), col = f.col.kid(f.key, f.dup), ct = this.sheetOf(node);
      if (ct) {
        const kcol = this.one ? col : ct.colRoot;
        if (t === 2) { this.stack.push({ t: 2, table: ct, col: kcol, node, n: 0, parentRow: f.row, parentTable: f.table, parentCol: col }); return; }
        // one object where other records have an array of objects: one row of that sheet
        this.c.notArray++;
        if (!this.one) this.put(f.row, this.rowsCol(f.table, col), 'n', 1, 'g');
        this.stack.push({ t: 1, row: this.newRow(ct, f.row, 1), table: ct, col: kcol, node, keys: new Keys(), any: false, record: true });
        return;
      }
      if (t === 2) { const ft = { text: new CellText(this.limits.cellText), row: f.row, where: this.ownCol(f.table, col) }; this.stack.push(ft); ft.text.begin(2); return; }
      this.stack.push({ t: 1, row: f.row, table: f.table, col, node, keys: new Keys(), any: false, record: false });
      return;
    }
    // an item of an array that makes rows
    f.n++;
    const r = this.newRow(f.table, f.parentRow, f.n);
    if (t === 1) { this.stack.push({ t: 1, row: r, table: f.table, col: f.col, node: f.node, keys: new Keys(), any: false, record: true }); return; }
    // an array as an item: a row whose "value" cell holds it as JSON text
    this.c.scalarItems++;
    const ft = { text: new CellText(this.limits.cellText), row: r, where: this.valueCol(f.table, f.col), item: true };
    this.stack.push(ft); ft.text.begin(2);
  }
  key(k) {
    const f = this.stack[this.stack.length - 1];
    if (f.text) { f.text.key(k); return; }
    f.key = k; f.dup = f.keys.add(k);
  }
  scalar(kind, text) {
    const f = this.stack[this.stack.length - 1], c = this.c;
    if (f && f.text) { f.text.scalar(kind, text); return; }
    if (!f) { // the file is one value
      const tbl = this.tables[0], r = this.newRow(tbl, null, 0);
      this.place(r, this.valueCol(tbl, tbl.colRoot), kind, text);
      this.done(r);
      return;
    }
    if (f.t === 1) {
      f.any = true;
      const node = this.kidNode(f), col = f.col.kid(f.key, f.dup), ct = this.sheetOf(node);
      if (ct) {
        if (kind === 'z') { c.nullsLeft++; if (!this.one) this.put(f.row, this.rowsCol(f.table, col), null); return; }
        // a value where other records have an array of objects: one row of that sheet, in its column "value"
        c.notArray++;
        if (!this.one) this.put(f.row, this.rowsCol(f.table, col), 'n', 1, 'g');
        const r = this.newRow(ct, f.row, 1);
        this.place(r, this.valueCol(ct, this.one ? col : ct.colRoot), kind, text);
        this.done(r);
        return;
      }
      this.place(f.row, this.ownCol(f.table, col), kind, text);
      return;
    }
    // an item of an array that makes rows
    f.n++;
    const r = this.newRow(f.table, f.parentRow, f.n);
    if (kind !== 'z') c.scalarItems++;
    this.place(r, this.valueCol(f.table, f.col), kind, text);
    this.done(r);
  }
  end() {
    const f = this.stack.pop();
    if (f.text) {
      f.text.end();
      if (f.inner) return;
      const c = this.c;
      c.inside += f.text.values;
      if (f.text.len === 2) { c.emptyArrays++; this.put(f.row, f.where, null); }
      else { c.arrays++; this.put(f.row, f.where, 's', f.text.text(), 'k'); }
      if (f.item) this.done(f.row);
      return;
    }
    if (f.t === 2) {
      if (f.n === 0 && f.parentRow) this.c.emptyArrays++;
      if (f.parentRow && !this.one) this.put(f.parentRow, this.rowsCol(f.parentTable, f.parentCol), 'n', f.n, 'g');
      return;
    }
    if (!f.any && !f.record) this.c.emptyObjects++;
    if (f.record) this.done(f.row);
  }
  badLine() {}
  blank() {}
  // after the pass: cells left empty where a record has no value (own sheets and arrays in a cell)
  finish() {
    if (this.stack.length) throw new JsonError('changed');
    if (!this.one) for (const t of this.tables) this.c.missing += t.rows * (t.names.length - t.madeCols) - t.touched;
  }
}

// ---------- the plan ----------
class PlanSink {
  constructor(limits) { this.limits = limits; this.cells = 0; this.chars = 0; this.placed = 0; this.repeated = 0; this.made = 0; this.arrays = 0; }
  row(t, no, cells) {
    for (const x of cells) {
      this.cells++;
      if (x[3] === 'm') this.placed++; else if (x[3] === 'r') this.repeated++; else if (x[3] === 'k') this.arrays++; else this.made++;
      if (x[1] === 's') { this.chars += x[2].length; if (this.chars > this.limits.chars) throw new JsonError('chars', { limit: this.limits.chars }); }
    }
    if (this.cells > this.limits.cells) throw new JsonError('cells', { limit: this.limits.cells });
    if (t.preview.length < PREVIEW.rows) t.preview.push({ no, cells });
  }
}

// plan(file, sc, settings) -> the view the page draws: { mode, sheets: [{ id, name, path, parent, names, rows, preview,
// carried, keyChoices }], counts, cells, account, oneRows, carry }. The column carried into child sheets: the one chosen,
// or (auto) the first of id and _id, a column of the record itself, that every row fills with a value, each different.
export async function plan(file, sc, settings, { onBytes = () => {}, piece, limits = LIMITS, stem = 'data' } = {}) {
  const b = new Builder(sc, settings, { limits, stem });
  const sink = (b.sink = new PlanSink(limits));
  await lex(file, new Lexer(b, { jsonl: sc.jsonl, skip: sc.skip }), onBytes, piece);
  b.finish();
  const carry = new Map();
  for (const t of b.tables) {
    if (!t.watch) continue;
    const w = t.watch.find((x) => x.chosen || (x.full && t.rows > 0));
    if (w) carry.set(t.id, { key: w.key, dup: w.dup, name: w.name, vals: w.vals });
  }
  // the view: Parent <key> put in each child sheet that carries one (the write pass makes it in its place)
  let keyCells = 0, renamedNow = 0;
  for (const t of b.tables) t.renamedHere = namesOf(t.wantedNames, t.madeFlags).renamed;
  const sheets = b.tables.map((t) => {
    const k = t.parent && carry.get(t.parent.id);
    let names = t.names, preview = t.preview;
    if (k) {
      const at = t.rowCol >= 0 ? 1 : 0;
      const again = namesOf([...t.wantedNames.slice(0, at), `Parent ${k.name}`, ...t.wantedNames.slice(at)], [...t.madeFlags.slice(0, at), true, ...t.madeFlags.slice(at)]);
      names = again.names;
      renamedNow += again.renamed - t.renamedHere;
      if (names.length > limits.columns) throw new JsonError('columns', { limit: limits.columns, sheet: t.wanted });
      preview = preview.map((p) => {
        const v = k.vals[t.rowCol >= 0 ? p.cells[0][2] : 2];
        const cells = p.cells.map((c) => (c[0] >= at ? [c[0] + 1, c[1], c[2], c[3]] : c));
        if (v) cells.splice(at, 0, [at, v[0], v[1], 'r']);
        return { no: p.no, cells };
      });
      if (t.perParent) t.perParent.forEach((n, no) => { if (k.vals[no]) keyCells += n; });
    }
    // the columns a sheet may carry: the record's own columns that hold values (not its arrays), first met first
    const keyChoices = [];
    let keyMore = 0;
    if (t.kidsOf && t.colRoot.kids) for (const list of t.colRoot.kids.values()) for (const col of list) if (col && col.own >= 0) { if (keyChoices.length < KEY_CHOICES) keyChoices.push({ key: col.key, dup: col.dup, name: segName(col.key, col.dup) }); else keyMore++; }
    const kc = carry.get(t.id);
    return { id: t.id, name: t.sheet, path: t.path, parent: t.parent ? t.parent.id : null, names, rows: t.rows, preview, carried: kc ? kc.name : null, keyChoices, keyMore };
  });
  const cells = sink.cells + keyCells;
  if (cells > limits.cells) throw new JsonError('cells', { limit: limits.cells });
  const c = b.c;
  c.repeated = sink.repeated + keyCells; c.made = sink.made; c.placed = sink.placed; c.renamed += renamedNow;
  const N = sc.counts.values;
  return {
    mode: b.mode, sheets, counts: c, cells, chars: sink.chars, oneRows: b.oneRows,
    account: { values: N, placed: c.placed, nulls: c.nullsLeft, inside: c.inside, arrays: c.arrays, same: c.placed + c.nullsLeft + c.inside === N },
    carry,
  };
}

// ---------- .xlsx ----------
const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG_REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const CT = 'application/vnd.openxmlformats-officedocument.spreadsheetml';
export const colName = (i) => { let s = ''; for (i++; i > 0; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + ((i - 1) % 26)) + s; return s; };
// styles: 0 General (numbers, true and false), 1 Text (format 49: a value typed in later stays text), 2 bold Text (header)
const STYLES = `${XML_HEAD}<styleSheet xmlns="${NS}"><fonts count="2"><font><sz val="11"/><name val="Calibri"/><family val="2"/></font><font><b/><sz val="11"/><name val="Calibri"/><family val="2"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="49" fontId="1" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
// FNV-1a over a sheet's cells as "row:column:kind:value", to compare the .xlsx read back with what was written
export const hashStep = (h, s) => { for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; } return h; };
// a text cell's value in the .xlsx: cut at Excel's 32,767 characters (not between the two halves of a pair)
export const cutCell = (s) => { if (s.length <= EXCEL.cell) return s; const c = s.charCodeAt(EXCEL.cell - 1); return s.slice(0, c >= 0xd800 && c <= 0xdbff ? EXCEL.cell - 1 : EXCEL.cell); };
const inline = (ref, v, s) => `<c r="${ref}" t="inlineStr" s="${s}"><is><t${/^\s|\s$/.test(v) ? ' xml:space="preserve"' : ''}>${xlsxText(v)}</t></is></c>`;

class XlsxSink {
  constructor(fflate, view) {
    this.f = fflate; this.enc = new TextEncoder(); this.chunks = []; this.failed = null; this.w = newWritten();
    this.zip = new fflate.Zip((err, dat) => { if (err) this.failed = err; else this.chunks.push(dat); });
    this.sheets = view.sheets.map((p, i) => {
      const part = new fflate.ZipDeflate(`xl/worksheets/sheet${i + 1}.xml`, { level: 6 });
      this.zip.add(part);
      const letters = p.names.map((_, k) => colName(k));
      const s = { part, xml: '', hash: 2166136261 >>> 0, cells: 0, last: p.names.length ? 1 : 0, letters, width: p.names.length }; // last: the last row with a cell
      s.xml = `${XML_HEAD}<worksheet xmlns="${NS}"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols><col min="1" max="${Math.max(1, p.names.length)}" width="16" customWidth="1"/></cols><sheetData><row r="1">`;
      p.names.forEach((n, k) => { const v = cutCell(n); s.xml += inline(letters[k] + '1', v, 2); s.hash = hashStep(s.hash, `1:${k}:s:${v}\u0001`); s.cells++; });
      s.xml += '</row>';
      return s;
    });
  }
  row(t, no, cells) {
    const s = this.sheets[t.index], w = this.w;
    let x = `<row r="${no}">`;
    for (const c of cells) {
      if (c[0] >= s.width) throw new JsonError('changed');
      const ref = s.letters[c[0]] + no;
      let val;
      if (c[1] === 'n') { val = String(c[2]); x += `<c r="${ref}"><v>${val}</v></c>`; }
      else if (c[1] === 'b') { val = c[2] ? '1' : '0'; x += `<c r="${ref}" t="b"><v>${val}</v></c>`; }
      else {
        val = cutCell(c[2]);
        if (val.length < c[2].length) w.long++;
        if (!xmlCanHold(val)) w.controls++;
        x += inline(ref, val, 1);
      }
      s.hash = hashStep(s.hash, `${no}:${c[0]}:${c[1]}:${val}\u0001`);
      s.cells++; w.cells++;
      if (c[3] === 'm') w.placed++; else if (c[3] === 'k') w.arrays++; else if (c[3] === 'r') w.repeated++; else w.made++;
    }
    s.xml += x + '</row>';
    if (cells.length) s.last = no;
    if (s.xml.length >= 1 << 18) { s.part.push(this.enc.encode(s.xml), false); s.xml = ''; }
    if (this.failed) throw this.failed;
  }
  // the last sheet (rows of two cells: what, value) and the parts of the package -> the Blob
  blob(names, about) {
    for (const s of this.sheets) { s.part.push(this.enc.encode(s.xml + '</sheetData></worksheet>'), true); s.xml = ''; }
    const k = this.sheets.length + 1, part = new this.f.ZipDeflate(`xl/worksheets/sheet${k}.xml`, { level: 6 });
    this.zip.add(part);
    let xml = `${XML_HEAD}<worksheet xmlns="${NS}"><cols><col min="1" max="1" width="56" customWidth="1"/><col min="2" max="2" width="40" customWidth="1"/></cols><sheetData>`;
    about.forEach((r, i) => {
      xml += `<row r="${i + 1}">`;
      r.forEach((v, j) => { if (v === '' || v === null || v === undefined) return; const ref = colName(j) + (i + 1); xml += typeof v === 'number' ? `<c r="${ref}"><v>${v}</v></c>` : inline(ref, cutCell(String(v)), i === 0 ? 2 : 1); });
      xml += '</row>';
    });
    part.push(this.enc.encode(xml + '</sheetData></worksheet>'), true);
    const all = [...names, ABOUT];
    const statics = [
      ['[Content_Types].xml', `${XML_HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${CT}.sheet.main+xml"/>${all.map((s, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="${CT}.worksheet+xml"/>`).join('')}<Override PartName="/xl/styles.xml" ContentType="${CT}.styles+xml"/></Types>`],
      ['_rels/.rels', `${XML_HEAD}<Relationships xmlns="${PKG_REL}"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
      ['xl/workbook.xml', `${XML_HEAD}<workbook xmlns="${NS}" xmlns:r="${REL}"><sheets>${all.map((s, i) => `<sheet name="${xlsxAttr(s)}" sheetId="${i + 1}" r:id="rId${i + 2}"/>`).join('')}</sheets></workbook>`],
      ['xl/_rels/workbook.xml.rels', `${XML_HEAD}<Relationships xmlns="${PKG_REL}"><Relationship Id="rId1" Type="${REL}/styles" Target="styles.xml"/>${all.map((s, i) => `<Relationship Id="rId${i + 2}" Type="${REL}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}</Relationships>`],
      ['xl/styles.xml', STYLES],
    ];
    for (const [n, x] of statics) { const f = new this.f.ZipDeflate(n, { level: 6 }); this.zip.add(f); f.push(this.enc.encode(x), true); }
    this.zip.end();
    if (this.failed) throw this.failed;
    return new Blob(this.chunks, { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  }
}

// ---------- CSV (RFC 4180: a field with a comma, a quote, CR or LF in quotes, a quote doubled; CRLF after each row) ----------
const csvCell = (s) => (/[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
export const cellText = (c) => (c[1] === 'n' ? String(c[2]) : c[1] === 'b' ? (c[2] ? 'true' : 'false') : c[2]);
class CsvSink {
  constructor(view) {
    this.enc = new TextEncoder(); this.w = newWritten();
    this.files = view.sheets.map((p) => ({ parts: [new Uint8Array([0xef, 0xbb, 0xbf])], buf: p.names.map(csvCell).join(',') + '\r\n', width: p.names.length }));
  }
  row(t, no, cells) {
    const f = this.files[t.index], w = this.w, out = new Array(f.width).fill('');
    for (const c of cells) {
      if (c[0] >= f.width) throw new JsonError('changed');
      const s = cellText(c);
      out[c[0]] = s;
      if (c[1] === 's' && csvFormula(s)) w.formulas++;
      w.cells++;
      if (c[3] === 'm') w.placed++; else if (c[3] === 'k') w.arrays++; else if (c[3] === 'r') w.repeated++; else w.made++;
    }
    f.buf += out.map(csvCell).join(',') + '\r\n';
    if (f.buf.length > 1 << 20) { f.parts.push(this.enc.encode(f.buf)); f.buf = ''; }
  }
  blobs() { return this.files.map((f) => { f.parts.push(this.enc.encode(f.buf)); f.buf = ''; return new Blob(f.parts, { type: 'text/csv;charset=utf-8' }); }); }
}
export const csvOfRows = (rows) => new Blob([new Uint8Array([0xef, 0xbb, 0xbf]), new TextEncoder().encode(rows.map((r) => r.map((v) => csvCell(String(v ?? ''))).join(',') + '\r\n').join(''))], { type: 'text/csv;charset=utf-8' });

// write(file, sc, settings, view, { fflate, format, about }) -> { blob (xlsx), blobs (CSV, one per sheet), names, written,
// account }. The rows are made again from the file (the same builder as the plan, given the plan's carried columns); a
// write whose sheets or columns differ from the plan's, or whose account does not close, is refused, never given.
export async function write(file, sc, settings, view, { fflate, format = 'xlsx', about = [], onBytes = () => {}, piece, limits = LIMITS, stem = 'data' } = {}) {
  if (format === 'xlsx') {
    const over = view.sheets.find((s) => s.rows + 1 > EXCEL.rows);
    if (over) throw new JsonError('rows', { limit: EXCEL.rows, sheet: over.name, rows: over.rows });
    const wide = view.sheets.find((s) => s.names.length > EXCEL.columns);
    if (wide) throw new JsonError('columns', { limit: EXCEL.columns, sheet: wide.name });
  }
  const b = new Builder(sc, settings, { limits, stem, carry: view.carry });
  b.tables.forEach((t, i) => { t.index = i; });
  if (b.tables.length !== view.sheets.length) throw new JsonError('changed');
  const sink = (b.sink = format === 'xlsx' ? new XlsxSink(fflate, view) : new CsvSink(view));
  await lex(file, new Lexer(b, { jsonl: sc.jsonl, skip: sc.skip }), onBytes, piece);
  b.finish();
  // the same sheets and columns as the plan
  b.tables.forEach((t, i) => { const p = view.sheets[i]; if (t.names.length !== p.names.length || t.names.some((n, k) => n !== p.names[k]) || t.rows !== p.rows) throw new JsonError('changed'); });
  const w = sink.w, c = b.c, N = sc.counts.values;
  // the account, from what was written: every value is in a cell, an empty cell for null, or inside an array kept as text
  const account = { values: N, placed: w.placed, nulls: c.nullsLeft, inside: c.inside, arrays: w.arrays, same: w.placed + c.nullsLeft + c.inside === N && w.arrays === c.arrays };
  if (!account.same) throw new JsonError('account', account);
  const names = b.tables.map((t) => t.sheet);
  if (format === 'xlsx') {
    const blob = sink.blob(names, about);
    return { blob, names, written: w, account, sheets: sink.sheets.map((s) => ({ cells: s.cells, last: s.last, hash: s.hash, cols: s.width })) };
  }
  return { blobs: sink.blobs(), names, written: w, account };
}

// the .xlsx read back (src/sheet-read), each sheet: { rows (the last row), cols, cells, hash } in the form the writer
// hashed; names: the sheet names read
// onRows(rows of this sheet read so far, whether the sheet is done) every 5,000 rows and at the end of each sheet
export async function readBack(blob, sheetRead, count, onRows) {
  const doc = await sheetRead.open(blob);
  if (doc.error) return { error: doc.error };
  const out = [];
  for (let i = 0; i < count; i++) {
    // sparse: only the cells that hold a value are visited (2026-12-17: a new key on each row made rows x columns)
    const it = sheetRead.rows(doc, i, { sparse: true });
    let last = 0, cols = 0, cells = 0, hash = 2166136261 >>> 0, seen = 0;
    for await (const r of it) {
      seen++;
      // (the keys of the cells there are: forEach would look at each index up to the last)
      for (const key of Object.keys(r.cells)) {
        const k = Number(key), c = r.cells[k];
        if (!c || c.v === null || c.v === undefined) continue;
        const val = c.t === 'b' ? (c.v ? '1' : '0') : String(c.v);
        cells++; if (r.row > last) last = r.row; if (k + 1 > cols) cols = k + 1;
        hash = hashStep(hash, `${r.row}:${k}:${c.t === 'd' ? 'n' : c.t}:${val}\u0001`);
      }
      if (onRows && seen % 5000 === 0) onRows(seen);
    }
    if (onRows) onRows(seen, true);
    if (it.info.error) return { error: it.info.error.error || 'failed' };
    out.push({ last, cols, cells, hash });
  }
  return { names: doc.sheets.map((s) => s.name), sheets: out };
}

// the whole way a file goes through, with the first choices, into CSV text per sheet (tests/hostile.mjs gives it hostile
// files) -> [Blob]
export async function csvOf(file, limits = LIMITS) {
  const sc = await scan(file, { limits });
  const settings = { mode: 'sheets', chosen: firstChoice(sc, limits), keys: {} };
  const view = await plan(file, sc, settings, { limits });
  return (await write(file, sc, settings, view, { format: 'csv', limits })).blobs;
}

// what the page is told of a scan (the worker's answer to open; tests/hostile-seeds/json-to-excel.mjs makes the same)
export function openAnswer(sc, limits = LIMITS) {
  const f = firstOf(sc, limits);
  return { counts: sc.counts, top: sc.top, jsonl: sc.jsonl, bad: sc.bad, encoding: sc.encoding.name, bom: sc.encoding.bom, first: f.chosen, left: f.left, tables: sc.tables.map((x) => ({ id: x.id, path: x.full, parent: x.parent.id, items: x.items })) };
}

// ---------- the jobs of the worker ----------
// new TableJobs({ fflate, sheetRead }).run(job, tell) -> answer, or { error: { code, … } }. Jobs:
//   { type: 'open', file }        the scan: { counts, top, jsonl, bad, encoding, bom, first, tables: [{ id, path, parent, items }] }
//   { type: 'plan', settings }    { view }: as plan() gives it, without carry
//   { type: 'save', out, about }  { blob, name, written, account, back, same } (out: 'xlsx' or 'csv'; the settings of the
//                                 last plan; CSV of more than one sheet: a ZIP of one CSV per sheet and about.csv)
// tell({ phase: 'scan' | 'plan' | 'write' | 'check', done, total }) as the passes go (bytes read; sheets read back).
export class TableJobs {
  constructor({ fflate, sheetRead }) { this.fflate = fflate; this.sheetRead = sheetRead; this.file = null; this.sc = null; this.view = null; this.settings = null; }
  stem() { return (this.file.name || 'data.json').replace(/\.(json|jsonl|ndjson|txt)$/i, '') || 'data'; }
  async run(job, tell = () => {}) {
    try {
      if (job.type === 'open') return await this.open(job, tell);
      if (!this.sc) return { error: { code: 'no-file' } };
      if (job.type === 'plan') return await this.plan(job, tell);
      if (job.type === 'save') return await this.save(job, tell);
      return { error: { code: 'job' } };
    } catch (e) {
      if (e instanceof JsonError) return { error: { ...e.info, code: e.code } };
      if (e instanceof RangeError) return { error: { code: 'memory' } };
      if (e && (e.name === 'NotReadableError' || e.name === 'NotFoundError')) return { error: { code: 'unreadable' } };
      return { error: { code: 'internal', detail: String(e && e.message).slice(0, 300) } };
    }
  }
  async open({ file }, tell) {
    this.file = null; this.sc = null; this.view = null;
    const sc = await scan(file, { onBytes: (done, total) => tell({ phase: 'scan', done, total }) });
    this.file = file; this.sc = sc;
    return { scan: openAnswer(sc) };
  }
  async plan({ settings }, tell) {
    this.settings = settings || { mode: 'sheets' };
    this.view = await plan(this.file, this.sc, this.settings, { onBytes: (done, total) => tell({ phase: 'plan', done, total }), stem: this.stem() });
    const { carry, ...view } = this.view;
    return { view };
  }
  async save({ out, about }, tell) {
    if (!this.view) return { error: { code: 'no-plan' } };
    const format = out === 'csv' ? 'csv' : 'xlsx', stem = this.stem();
    const r = await write(this.file, this.sc, this.settings, this.view, { fflate: this.fflate, format, about: about || [], onBytes: (done, total) => tell({ phase: 'write', done, total }), stem });
    if (format === 'csv') {
      if (r.blobs.length === 1) return { blob: r.blobs[0], name: `${stem}.csv`, names: r.names, written: r.written, account: r.account, same: true };
      // one CSV per sheet in a ZIP, with the rows of the last sheet as about.csv
      const files = {}, used = new Set();
      for (let i = 0; i < r.blobs.length; i++) { let n = `${r.names[i]}.csv`; for (let k = 2; used.has(n.toLowerCase()); k++) n = `${r.names[i]} (${k}).csv`; used.add(n.toLowerCase()); files[n] = [new Uint8Array(await r.blobs[i].arrayBuffer()), { level: 6 }]; }
      files['about.csv'] = [new Uint8Array(await csvOfRows(about || []).arrayBuffer()), { level: 6 }];
      return { blob: new Blob([this.fflate.zipSync(files)], { type: 'application/zip' }), name: `${stem}.zip`, names: r.names, written: r.written, account: r.account, same: true };
    }
    // the rows read back, counted against the rows written (with each sheet's header row)
    const total = r.sheets.reduce((a, s) => a + s.last, 0);
    let before = 0;
    tell({ phase: 'check', done: 0, total });
    const back = await readBack(r.blob, this.sheetRead, r.names.length, (n, end) => { tell({ phase: 'check', done: Math.min(total, before + n), total }); if (end) before += n; });
    const same = !back.error && back.names.slice(0, r.names.length).every((n, i) => n === r.names[i]) && r.sheets.every((s, i) => { const x = back.sheets[i]; return x.cells === s.cells && x.last === s.last && x.hash === s.hash && x.cols <= s.cols; });
    const sheets = r.sheets.map((s, i) => ({ rows: s.last - 1, cols: s.cols, cells: s.cells, backRows: back.sheets ? back.sheets[i].last - 1 : 0, backCells: back.sheets ? back.sheets[i].cells : 0 }));
    return { blob: same ? r.blob : null, name: `${stem}.xlsx`, names: r.names, written: r.written, account: r.account, sheets, same };
  }
}
